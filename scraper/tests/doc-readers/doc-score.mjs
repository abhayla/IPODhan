// D32: score a document reader's output against human-checkable answers, per field.
// Verdicts: CORRECT, WRONG (a value that differs), MISSED (expected a value, reader gave none),
// FALSE_POSITIVE (expected NOT_PRINTED, reader gave a value). Reject, never auto-correct (D36).

const norm = (s) => String(s).toLowerCase().replace(/[\s.,'"’()\-–_]+/g, ' ').trim();

export function valuesMatch(expected, actual) {
  if (expected === null || expected === undefined) return actual === null || actual === undefined;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return false;
    const a = new Set(expected.map(norm));
    const b = new Set(actual.map((x) => norm(typeof x === 'object' && x !== null ? (x.name ?? JSON.stringify(x)) : x)));
    return a.size === b.size && [...a].every((x) => b.has(x));
  }
  if (typeof expected === 'object') return JSON.stringify(expected) === JSON.stringify(actual);
  const eNum = typeof expected === 'number' ? expected : Number(String(expected).replace(/,/g, ''));
  if (typeof expected === 'number' || (/^[\d.,\s-]+$/.test(String(expected)) && String(expected).trim() !== '' && !Number.isNaN(eNum))) {
    const aNum = typeof actual === 'number' ? actual : Number(String(actual ?? '').replace(/,/g, ''));
    return !Number.isNaN(aNum) && Math.abs(aNum - eNum) < 0.005;
  }
  return actual !== null && actual !== undefined && norm(expected) === norm(actual);
}

const readerValue = (cell) => (cell && cell.state === 'VALUE' ? cell.value : cell && cell.state === undefined ? cell.value : null);

// The reader reports money in the unit the document prints (extraction.unit); answers are in rupees million.
const AMOUNT_FIELDS = new Set(['fresh_issue_amount', 'ofs_amount']);
const TO_MILLIONS = { million: 1, millions: 1, crore: 10, crores: 10, lakh: 0.1, lakhs: 0.1, thousand: 0.001, thousands: 0.001, rupee: 1e-6, rupees: 1e-6 };

export function readerAmountInMillions(value, unit) {
  const factor = TO_MILLIONS[String(unit ?? '').trim().toLowerCase()];
  const n = typeof value === 'number' ? value : Number(String(value ?? '').replace(/,/g, ''));
  return factor === undefined || Number.isNaN(n) ? undefined : n * factor;
}

// Amount answers carry {value, printed, unit}; the reader emits a plain number, so score on the million-rupee value.
// A yearly series is also an object, so only the amount shape is flattened.
export const flattenAmounts = (fields) =>
  Object.fromEntries(Object.entries(fields).map(([k, c]) => [k, c.value && typeof c.value === 'object' && !Array.isArray(c.value) && 'printed' in c.value ? { ...c, value: c.value.value } : c]));

// Yearly series ({ "2025": 6354.66 }). Money is compared in rupees million, per-share figures as printed. A value
// for a year the document does not have, or a differing value, is WRONG; a year simply left out is MISSED.
const PER_SHARE_SERIES = new Set(['eps_basic_by_fy']);
function scoreSeries(field, expected, got, unit) {
  if (!got || typeof got !== 'object' || Object.keys(got).length === 0) return 'MISSED';
  for (const [year, raw] of Object.entries(got)) {
    if (!(year in expected)) return 'WRONG';
    const n = PER_SHARE_SERIES.has(field) ? Number(raw) : readerAmountInMillions(raw, unit);
    // 0.01: the reader and the answer each round once.
    if (n === undefined || !(Math.abs(n - expected[year]) <= Math.max(0.01, Math.abs(expected[year]) * 1e-6))) return 'WRONG';
  }
  return Object.keys(expected).every((year) => year in got) ? 'CORRECT' : 'MISSED';
}

const NIL_LEG_OF = { ofs_amount: 'FRESH_ONLY', fresh_issue_amount: 'OFS_ONLY' };

export function scoreDocument(answers, readerFields, readerUnit) {
  const out = {};
  for (const [field, exp] of Object.entries(answers)) {
    const cell = readerFields?.[field];
    let got = readerValue(cell);
    if (field.endsWith('_by_fy') && exp.status === 'STATED') {
      out[field] = scoreSeries(field, exp.value, got, readerUnit);
      continue;
    }
    // An amount in an unknown unit can never score CORRECT: it becomes an impossible value, hence WRONG.
    if (AMOUNT_FIELDS.has(field) && got !== null && got !== undefined) got = readerAmountInMillions(got, readerUnit) ?? Symbol('unit-unknown').toString();
    const has = got !== null && got !== undefined && !(Array.isArray(got) && got.length === 0);
    if (exp.status === 'STATED') out[field] = !has ? 'MISSED' : valuesMatch(exp.value, got) ? 'CORRECT' : 'WRONG';
    // An offer that is entirely the other kind has 0 of this leg, printed as "Not applicable".
    else if (exp.status === 'NOT_PRINTED') out[field] = !has || (answers.issue_structure?.value === NIL_LEG_OF[field] && got === 0) ? 'CORRECT' : 'FALSE_POSITIVE';
  }
  return out;
}

// Per field key `<docType>.<field>`: expected count, correct count, wrong + false-positive count.
export function aggregate(perDoc) {
  const fields = {};
  for (const { docType, verdicts } of perDoc) {
    for (const [field, v] of Object.entries(verdicts)) {
      const key = `${docType}.${field}`;
      const f = (fields[key] ||= { expected: 0, correct: 0, wrong: 0, missed: 0 });
      f.expected += 1;
      if (v === 'CORRECT') f.correct += 1;
      else if (v === 'MISSED') f.missed += 1;
      else f.wrong += 1;
    }
  }
  for (const f of Object.values(fields)) f.score = f.expected ? Math.round((f.correct / f.expected) * 1000) / 1000 : null;
  return fields;
}

// The gate: no field's correct count may fall, no field's wrong count may rise, no baseline field may vanish.
export function gate(baseline, current) {
  const failures = [];
  for (const [key, b] of Object.entries(baseline)) {
    const c = current[key];
    if (!c) { failures.push(`${key}: in the baseline but not scored now`); continue; }
    if (c.expected === b.expected) {
      if (c.correct < b.correct) failures.push(`${key}: correct ${b.correct} -> ${c.correct} of ${c.expected}`);
      if (c.wrong > b.wrong) failures.push(`${key}: wrong ${b.wrong} -> ${c.wrong}`);
    } else if (c.expected > 0 && c.correct / c.expected < b.correct / b.expected - 1e-9) {
      failures.push(`${key}: score ${b.score} -> ${c.score} (set size changed ${b.expected} -> ${c.expected}; refresh the baseline in the same PR)`);
    }
  }
  return failures;
}
