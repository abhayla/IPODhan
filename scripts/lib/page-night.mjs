// Night-over-night view of the page completeness report (row E-nightly-page-check). Pure functions only; the CLI is
// scripts/page-night-report.mjs. A "cell" is one field on one IPO page.
export const GROUP = {
  value: 'shown', not_applicable: 'proven', valid_reason: 'proven', not_measurable: 'unmeasured',
  fail_two_sites: 'unproven', fail_one_site: 'unproven', fail_no_proof: 'unproven',
};
const CAUSE = {
  fail_two_sites: 'blank here, both comparison sites show a value',
  fail_one_site: 'blank here, one comparison site shows a value',
  fail_no_proof: 'blank with no proven reason',
};
// Stored values that move by themselves; a change in them says nothing about data quality.
const VOLATILE = /(^|\.)(id|ipoId|registrarId)$|(updated|created|scraped|verified|edit)(At)?$|At$|subscription|listingGain|lastPrice|currentPrice|metadata/i;
const SNAPSHOT_PARTS = ['ipo', 'ipoDetails', 'financialData', 'ipoFinancials', 'listingPerformance', 'anchorInvestor'];

/** Flat "part.field" -> printed value, from the public detail API. Lists are left out: the page cells cover them. */
export function snapshot(detail) {
  const out = {};
  for (const part of SNAPSHOT_PARTS) {
    for (const [k, v] of Object.entries(detail?.[part] ?? {})) {
      const key = `${part}.${k}`;
      if (v === null || v === '' || typeof v === 'object' || VOLATILE.test(key)) continue;
      out[key] = String(v);
    }
  }
  return out;
}

const read = (report) => new Map((report?.results ?? []).filter((r) => r.fields).map((r) => [r.slug, r]));

export function counts(report) {
  const empty = () => ({ shown: 0, proven: 0, unproven: 0, unmeasured: 0 });
  const total = empty();
  const byField = {};
  const byIpo = {};
  for (const [slug, r] of read(report)) {
    byIpo[slug] = empty();
    for (const [field, cell] of Object.entries(r.fields)) {
      const g = GROUP[cell.class];
      byField[field] ??= empty();
      for (const n of [total, byField[field], byIpo[slug]]) n[g] += 1;
    }
  }
  return { total, byField, byIpo };
}

/** previous === null means there is no night to compare with: nothing is "new". */
export function compare(previous, current) {
  const before = read(previous);
  const becameBlank = [];
  const filled = [];
  const changed = [];
  const newFailures = [];
  const newIpos = [];
  if (!previous) return { baseline: false, becameBlank, filled, changed, newFailures, newIpos, goneIpos: [] };
  const now = read(current);
  for (const [slug, r] of now) {
    const old = before.get(slug);
    if (!old) newIpos.push(slug);
    for (const [field, cell] of Object.entries(r.fields)) {
      const was = old?.fields[field]?.class ?? null;
      const blankNow = cell.class !== 'value';
      if (was === 'value' && blankNow) becameBlank.push({ slug, field, class: cell.class });
      if (was && was !== 'value' && !blankNow) filled.push({ slug, field });
      if (GROUP[cell.class] === 'unproven' && GROUP[was] !== 'unproven') newFailures.push({ slug, field, class: cell.class });
    }
    for (const [key, from] of Object.entries(old?.snapshot ?? {})) {
      const to = r.snapshot?.[key] ?? null;
      if (to !== from) changed.push({ slug, key, from, to });
    }
  }
  return { baseline: true, becameBlank, filled, changed, newFailures, newIpos, goneIpos: [...before.keys()].filter((s) => !now.has(s)) };
}

/** One tracker row per field and cause, under a stable id so a known gap gets its count updated, not a twin. */
export function rowsFor(newFailures, current) {
  const failing = [...read(current)].flatMap(([slug, r]) => Object.entries(r.fields).filter(([, c]) => GROUP[c.class] === 'unproven').map(([field, c]) => ({ slug, field, class: c.class })));
  const rows = new Map();
  const idOf = (f) => `E-npc-${f.field}-${f.class.replace(/^fail_/, '').replace(/_/g, '-')}`;
  for (const f of newFailures) {
    if (!rows.has(idOf(f))) rows.set(idOf(f), { id: idOf(f), field: f.field, cause: CAUSE[f.class], ipos: [] });
    rows.get(idOf(f)).ipos.push(f.slug);
  }
  return [...rows.values()].map((r) => finish(r, failing.filter((f) => idOf(f) === r.id).map((f) => f.slug)));
}

// count and allIpos are everything failing tonight, so a routine may overwrite an open row with them; newIpos is tonight's.
function finish({ ipos, ...row }, allIpos) {
  return { ...row, newIpos: ipos, allIpos, count: allIpos.length, title: `${row.field}: ${row.cause} (${allIpos.length} IPOs, ${ipos.length} new)` };
}

/**
 * Values flagged tonight and not on the last night the value check ran, one row per field and verdict.
 * seenFlags === null means it has never run: nothing to compare with, so nothing is new.
 */
export function valueRows(seenFlags, current) {
  if (!seenFlags || current?.state !== 'checked') return [];
  const id = (f) => `${f.slug}|${f.key}|${f.verdict}`;
  const rowId = (f) => `E-npc-value-${f.key.replace(/[^A-Za-z0-9]+/g, '-')}-${f.verdict}`;
  const seen = new Set(seenFlags.map(id));
  const rows = new Map();
  for (const f of current.flagged.filter((x) => !seen.has(id(x)))) {
    if (!rows.has(rowId(f))) rows.set(rowId(f), { id: rowId(f), field: f.key, cause: f.verdict === 'failed' ? 'rule failed to run' : `shown value judged ${f.verdict} (${f.source})`, ipos: [] });
    rows.get(rowId(f)).ipos.push(f.slug);
  }
  return [...rows.values()].map((r) => finish(r, current.flagged.filter((f) => rowId(f) === r.id).map((f) => f.slug)));
}

// Requirement 12.6: the page tells a reader "Not stated in the offer document". Disproven when a source the nightly
// count already reads prints the value. A source not read proves nothing either way, so that claim is only counted.
const NOT_STATED = 'Not stated in the offer document';

export function falseAbsence(current) {
  const out = { named: [], noOtherValue: 0, notChecked: 0 };
  for (const [slug, r] of read(current)) {
    for (const [field, c] of Object.entries(r.fields)) {
      if (c.class === 'value' || c.class === 'not_applicable') continue;
      if (c.reason !== 'NOT_IN_FILING' && c.words !== NOT_STATED) continue;
      const sources = [c.cg && 'Chittorgarh', c.ipowatch && 'ipowatch'].filter(Boolean);
      if (sources.length) out.named.push({ slug, segment: r.segment, field, sources });
      else if (r.chittorgarh === 'read') out.noOtherValue += 1;
      else out.notChecked += 1;
    }
  }
  return out;
}

/** One row per field with a claim the last night did not have (D101, D113: a standing one is not new again). */
export function falseAbsenceRows(before, named) {
  const seen = new Set((before ?? []).map((n) => `${n.slug}|${n.field}`));
  const rows = new Map();
  for (const n of named.filter((x) => !seen.has(`${x.slug}|${x.field}`))) {
    if (!rows.has(n.field)) rows.set(n.field, { id: `E-npc-${n.field}-false-not-stated`, field: n.field, cause: 'page says "Not stated in the offer document" but another source shows a value', ipos: [] });
    rows.get(n.field).ipos.push(n.slug);
  }
  return [...rows.values()].map((r) => finish(r, named.filter((n) => n.field === r.field).map((n) => n.slug)));
}

// Above this share of current IPOs with no readable offer document, the value check did not really run.
export const MAX_WITHOUT_DOCUMENT = 0.3;

/** release-values.json from scripts/audit-release-values.mjs (row E-release-value-check): its rules, not ours. */
export function valueCheck(report) {
  if (!report?.rows) return { state: 'not checked', why: 'no value comparison result; no shown value is confirmed right' };
  const { ipoWithoutDocument = 0, comparedIpos = 0, secondOpinionPages = 0 } = report.summary ?? {};
  if (comparedIpos && ipoWithoutDocument > comparedIpos * MAX_WITHOUT_DOCUMENT) {
    return { state: 'not checked', why: `no readable offer document for ${ipoWithoutDocument} of ${comparedIpos} IPOs` };
  }
  const verdicts = {};
  report.rows.forEach((r) => { verdicts[r.verdict] = (verdicts[r.verdict] ?? 0) + 1; });
  const flagged = report.rows.filter((r) => r.verdict === 'wrong' || r.verdict === 'disputed').map((r) => ({ slug: r.slug, key: r.key, verdict: r.verdict, source: r.source, shown: r.after, note: r.note }));
  // Page rules (row E-nightly-page-rules): a 'wrong' or 'failed' one is flagged like a wrong value, so it gets a row.
  const pageRules = {};
  for (const f of report.pageRules ?? []) {
    if (f.verdict === 'ok') continue;
    pageRules[f.rule] ??= { wrong: 0, cannot_tell: 0, failed: 0 };
    pageRules[f.rule][f.verdict] += 1;
    if (f.verdict !== 'cannot_tell') flagged.push({ slug: f.slug, key: `rule.${f.rule}`, verdict: f.verdict, source: 'page rule', shown: f.shown, note: f.note });
  }
  return { state: 'checked', verdicts, ipoWithoutDocument, secondOpinionPages, unread: report.unread ?? [], flagged, pageRules };
}

/** Reasons this night cannot be trusted. An empty list is the only pass. */
export function problems(previous, current) {
  if (!current) return ['the check produced no report'];
  const s = current.summary;
  const out = [];
  if (s.pagesRead < s.currentIpos) out.push(`read ${s.pagesRead} of ${s.currentIpos} current IPO pages`);
  if (s.currentIpos === 0) out.push('no current IPO found');
  const was = previous?.summary?.pagesRead;
  if (was && s.pagesRead < was * 0.7) out.push(`read ${s.pagesRead} pages against ${was} the night before`);
  return out;
}

/** PR numbers from `git log --format=%s` subjects (merge commits and squash merges). */
export function mergedPrs(subjects) {
  const found = new Set();
  for (const s of subjects) {
    const m = s.match(/^Merge pull request #(\d+)/) ?? s.match(/\(#(\d+)\)$/);
    if (m) found.add(Number(m[1]));
  }
  return [...found].sort((a, b) => a - b);
}

/** The switch differences printed by the release pre-flight log. */
export function flagLines(log) {
  return [...new Set(String(log).split('\n').filter((l) => /FLAG_DIFFERS/.test(l) && !/echo|printf/.test(l))
    .map((l) => l.slice(l.indexOf('FLAG_DIFFERS')).trim()))];
}
