// D178 (owner, 26 Dec 2026): a test that passes on production and fails on the new version always stops a release;
// one failing on both does not, if cause, owner and row are known; a test that never ran is not a pass; the list of
// old failures only shrinks; security and rollback checks always stop. Pure judgements: release-brief.mjs collects.
import { auditRed, judge } from './release-known-red.mjs';
import { judgeRepeatRuns } from './release-repeat-runs.mjs';

const SIZES = ['desktop', 'phone'];
const RAN = new Set(['passed', 'failed', 'flaky']);
const listed = (e) => [e.cause, e.row, e.owner].every((v) => typeof v === 'string' && v.trim());
const some = (keys, n = 25) => [...keys.slice(0, n), ...(keys.length > n ? [`... and ${keys.length - n} more`] : [])];

function readList(label, list, sha, problems) {
  const byKey = new Map();
  if (!list) return problems.push(`no test result list for ${label}: tests that never ran are not a pass`), byKey;
  if (list.sha !== sha) problems.push(`the ${label} list is for ${list.sha}, not ${sha}`);
  if (list.run_errors?.length) problems.push(`${label}: the run reported an error, so it did not finish cleanly: ${list.run_errors[0]}`);
  const results = Array.isArray(list.results) ? list.results : [];
  for (const r of results) {
    const key = `${r.size} | ${r.name}`;
    if (!SIZES.includes(r.size) || !r.name) problems.push(`${label}: a result without a name or a known size: ${key}`);
    if (byKey.has(key)) problems.push(`${label} names one test twice: ${key}`);
    byKey.set(key, r.status);
  }
  const ran = results.filter((r) => RAN.has(r.status)).length;
  if (!Number.isInteger(list.listed) || list.listed < 1 || ran < list.listed) problems.push(`${label}: ${ran} test(s) ran of ${list.listed} listed`);
  for (const size of SIZES) if (!results.some((r) => r.size === size && RAN.has(r.status))) problems.push(`${label}: no test ran at ${size} size`);
  return byKey;
}

/** `lastOld` = the old-tests.json the last release wrote, 'none' for the first list, undefined when not given. */
export function judgeTests({ prod, cand, prodSha, candidate, known, lastOld, repeat }) {
  const problems = [];
  const before = readList('production', prod, prodSha, problems);
  const after = readList('the candidate', cand, candidate, problems);
  const entries = known.filter((e) => e.check === 'tests');
  const old = [];
  const broken = [];
  for (const [key, status] of after) {
    if (status !== 'failed') continue;
    (before.get(key) === 'failed' ? old : broken).push(key);
  }
  const gone = [...before].filter(([key, status]) => RAN.has(status) && !RAN.has(after.get(key))).map(([key]) => key);
  const entryOf = (key) => entries.find((e) => (e.item === key || e.items?.includes(key)) && listed(e));
  const unlisted = old.filter((key) => !entryOf(key));
  const repeated = repeat ? judgeRepeatRuns({ ...repeat, broken, prodSha, candidate }) : { accepted: new Set(), lines: [], problems: [] };
  problems.push(...some(broken.filter((k) => !repeated.accepted.has(k))).map((k) => `newly broken (does not fail on production): ${k}`));
  problems.push(...repeated.problems);
  problems.push(...some(gone).map((k) => `ran on production, never ran on the candidate: ${k}`));
  problems.push(...some(unlisted).map((k) => `fails on both, without a cause, a row and an owner: ${k}`));

  const lines = [`old failing tests: ${old.length}${lastOld?.items ? ` (last release ${lastOld.items.length})` : ''}`];
  if (lastOld === 'none') lines.push('NOT compared with a last release: the review must confirm this is the first list');
  else if (lastOld === undefined) {
    if (old.length) problems.push('the list of the last release was not given (--last-old-tests <file>, or none for the first list)');
  } else {
    if (lastOld.candidate !== prodSha) problems.push(`the last list is of ${lastOld.candidate}, not of what production serves`);
    const known_ = new Set(lastOld.items);
    problems.push(...some(old.filter((k) => !known_.has(k))).map((k) => `the old list may only shrink, this one is new on it: ${k}`));
  }
  const fixed = [...after].filter(([key, status]) => RAN.has(status) && status !== 'failed' && before.get(key) === 'failed').length;
  lines.push(`fixed since production: ${fixed}; code-declared skips (production ${prod?.declared_skipped ?? '?'}, candidate ${cand?.declared_skipped ?? '?'})`);
  // The reviewer has to check each accepted failure, so each is named; a group under one row is one line.
  const groups = new Map();
  for (const key of old) {
    const e = entryOf(key);
    if (e) groups.set(e, [...(groups.get(e) ?? []), key]);
  }
  for (const [e, keys] of groups) lines.push(`old failure ${some(keys, 5).join('; ')} (${e.row}, ${e.owner}: ${e.cause})`);
  return { ok: problems.length === 0, lines: [...problems, ...lines, ...repeated.lines], old: old.sort() };
}

/** Every item of every failing staging check must be listed with its value, whether or not production has it too. */
export function judgeAuditFailures(staging, prod, stagingLog, known) {
  if (staging.size === 0) return { ok: true, lines: [] };
  return judge('audit', auditRed(stagingLog, [...staging.keys()]), known);
}

/** audit:prod: new or larger on staging stops; failing on both needs a listed entry whose value is today's. */
export function judgeSiteFailures(staging, prod, known, size = (v) => Number(/\d+/.exec(v ?? '')?.[0] ?? 0)) {
  const worse = [...staging].filter(([n, v]) => !prod.has(n) || size(v) > size(prod.get(n))).map(([n]) => n);
  const shared = [...staging.keys()].filter((n) => !worse.includes(n));
  const judged = shared.length ? judge('audit-prod', { items: shared, problems: [], moved: new Map(shared.map((n) => [n, String(staging.get(n))])) }, known) : { ok: true, lines: [] };
  return { ok: worse.length === 0 && judged.ok, lines: [...worse.map((n) => `new or larger on staging: ${n}: ${staging.get(n)}`), ...judged.lines] };
}

/** `pulls` = [{ number, runs }] with the secret-scan runs of each PR's final head, newest first. */
// A PR stacked on another branch gets no scan of its own, and a later PR's scan reads a net diff that no longer
// shows a line added and then removed. So `scanOwn(pull)` scans such a PR's own added lines; it throws to refuse.
export function judgeSecretScan(pulls, scanOwn = null) {
  const bad = [];
  const scanned = [];
  for (const p of pulls) {
    if (p.runs[0]?.conclusion === 'success') continue;
    if (p.runs.length || !scanOwn) {
      bad.push(`#${p.number}: secret scan ${p.runs[0]?.conclusion ?? 'never ran'}`);
      continue;
    }
    try {
      scanOwn(p);
      scanned.push(`#${p.number}: no CI scan; its own added lines were scanned here and are clean`);
    } catch {
      bad.push(`#${p.number}: secret scan never ran, and the scan of its own added lines did not pass`);
    }
  }
  if (!pulls.length) bad.push('no pull request read, so no secret scan was read');
  return { ok: bad.length === 0, lines: bad.length ? bad : [`passed on the head of all ${pulls.length} pull requests`, ...scanned] };
}

// What the code serving today could not live with once the migration has run.
const BREAKS_OLD_CODE = /\b(DROP\s+(TABLE|COLUMN|TYPE|SCHEMA|VIEW)|RENAME|TRUNCATE|DELETE\s+FROM|SET\s+NOT\s+NULL|SET\s+DATA\s+TYPE|ALTER\s+COLUMN\s+\S+\s+TYPE)\b/i;

export function judgeRollback({ ancestor, branches, migrations }) {
  const problems = [];
  if (!ancestor) problems.push('what production serves is not an ancestor of the candidate: rolling back to it is not a plain rollback');
  if (!branches.length) problems.push('no release/prod-* branch points at what production serves, so there is no ref to roll back from');
  for (const m of migrations) {
    const hit = BREAKS_OLD_CODE.exec(m.sql.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''));
    if (hit) problems.push(`${m.file}: "${hit[0]}" would break the old code after a rollback`);
  }
  return {
    ok: problems.length === 0,
    lines: [
      ...problems,
      ...(branches.length ? [`rollback ref: ${branches.join(', ')}`] : []),
      `migrations added: ${migrations.length}`,
      'NOT checked: that a rollback deploy succeeds (no production change is made); the old code against the new schema and data beyond the statements above; data written by the new code, which a rollback does not undo; production settings changed since',
    ],
  };
}
