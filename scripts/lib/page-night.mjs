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
export function rowsFor(newFailures) {
  const rows = new Map();
  for (const f of newFailures) {
    const id = `E-npc-${f.field}-${f.class.replace(/^fail_/, '').replace(/_/g, '-')}`;
    if (!rows.has(id)) rows.set(id, { id, field: f.field, cause: CAUSE[f.class], ipos: [] });
    rows.get(id).ipos.push(f.slug);
  }
  return [...rows.values()].map((r) => ({ ...r, count: r.ipos.length, title: `${r.field}: ${r.cause} (${r.ipos.length} IPOs)` }));
}

/**
 * Values the comparison flags tonight that it did not flag the night before, one row per field and verdict.
 * previous === null or not checked: nothing to compare with, so nothing is new.
 */
export function valueRows(previous, current) {
  if (previous?.state !== 'checked' || current?.state !== 'checked') return [];
  const id = (f) => `${f.slug}|${f.key}|${f.verdict}`;
  const seen = new Set(previous.flagged.map(id));
  const rows = new Map();
  for (const f of current.flagged.filter((x) => !seen.has(id(x)))) {
    const rowId = `E-npc-value-${f.key.replace(/[^A-Za-z0-9]+/g, '-')}-${f.verdict}`;
    if (!rows.has(rowId)) rows.set(rowId, { id: rowId, field: f.key, cause: `shown value judged ${f.verdict} (${f.source})`, ipos: [] });
    rows.get(rowId).ipos.push(f.slug);
  }
  return [...rows.values()].map((r) => ({ ...r, count: r.ipos.length, title: `${r.field}: ${r.cause} (${r.ipos.length} IPOs)` }));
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
