#!/usr/bin/env node
// Nightly IPO page check (row E-nightly-page-check): compares tonight's page completeness report with the night
// before, lists what is built but not live, and writes one result file. Reads only; writes nothing but --out.
//
//   node scripts/page-night-report.mjs --current dir [--previous file] [--prod-sha sha] [--staging-sha sha] [--preflight-log file]
//     [--preflight-at ISO] [--values file] [--value-outcome success|failure] [--opening file] [--opening-outcome success|...]
//     [--baseline-lost reason] --out dir
//
// Exit 0 the check ran and covered every page; 2 it did not (missing report, short read). Gaps never fail the run.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { compare, counts, falseAbsence, falseAbsenceRows, flagLines, mergedPrs, problems, rowsFor, valueCheck, valueRows } from './lib/page-night.mjs';

const { values: a } = parseArgs({
  options: Object.fromEntries(['current', 'previous', 'baseline-lost', 'value-outcome', 'opening', 'opening-outcome', 'prod-sha', 'staging-sha', 'preflight-log', 'preflight-at', 'values', 'out'].map((k) => [k, { type: 'string' }])),
});
const file = (p) => (p && existsSync(p) ? readFileSync(p, 'utf8') : null);
const json = (p) => { const t = file(p); return t ? JSON.parse(t) : null; };

function notLive(sha) {
  if (!sha) return { state: 'not read', why: 'the production version address did not answer' };
  try {
    const log = execFileSync('git', ['log', '--format=%s', `${sha}..origin/main`], { encoding: 'utf8' });
    return { state: 'read', prodSha: sha, mergedNotOnProd: mergedPrs(log.split('\n')), releaseRow: 'not read: the workflow cannot read the tracker' };
  } catch (error) {
    return { state: 'not read', why: `git log ${sha}..origin/main failed: ${String(error.stderr ?? error.message).split('\n')[0]}` };
  }
}

// The morning advert check (scripts/ops/opening-day-check.py, requirement 12.7). One row per field and result, named
// every night it stands, so a row exists before bidding opens even if one morning's reading was missed.
function openingRows(record) {
  const rows = new Map();
  const add = (id, name, cause, slug) => {
    if (!rows.has(id)) rows.set(id, { id, field: name, cause, ipos: new Set() });
    rows.get(id).ipos.add(slug);
  };
  for (const ipo of record.ipos) {
    if (ipo.unread) add('E-npc-advert-unread', 'price band advert', 'not read, so the page was not checked before bidding', ipo.slug);
    for (const f of ipo.fields) {
      if (f.status !== 'DIFFERS' && f.status !== 'BLANK') continue;
      const cause = f.status === 'DIFFERS' ? 'differs from the price band advert' : 'blank though the price band advert prints it';
      add(`E-npc-advert-${f.field.replace(/[^A-Za-z0-9]+/g, '-')}-${f.status.toLowerCase()}`, f.field, cause, ipo.slug);
    }
  }
  return [...rows.values()].map(({ ipos, ...row }) => {
    const all = [...ipos];
    return { ...row, newIpos: all, allIpos: all, count: all.length, title: `${row.field}: ${row.cause} (${all.length} IPOs opening soon)` };
  });
}

const current = json(a.current && `${a.current}/page-completeness.json`);
const previous = json(a.previous);
const log = file(a['preflight-log']);
const switches = log
  ? { state: 'read', asOf: a['preflight-at'] ?? 'unknown', differsFromStaging: flagLines(log) }
  : { state: 'not read', why: 'no production release pre-flight log was available' };
const values = a['value-outcome'] === 'failure' ? valueCheck(null) : valueCheck(json(a.values));
const pageProblems = problems(previous, current);
if (a['baseline-lost']) pageProblems.push(a['baseline-lost']);
const bad = [...pageProblems];
const anchorProblems = (current?.results ?? []).flatMap((r) => (r.anchorList ?? []).map((p) => `${r.slug}: ${p}`));
if (anchorProblems.length) bad.push(`${anchorProblems.length} anchor table problem(s)`);
if (a['value-outcome'] === 'failure') bad.push('the value comparison did not finish cleanly');
else if (a['value-outcome'] && values.state !== 'checked') bad.push(`values were not checked: ${values.why}`);
// written after every IPO, so a job cut off still gives the rows it read
const openingRecord = json(a.opening);
if (a['opening-outcome'] && !(a['opening-outcome'] === 'success' && openingRecord?.complete)) bad.push(`the opening-day advert check did not finish (${a['opening-outcome']})`);
const unread = (openingRecord?.ipos ?? []).filter((i) => i.unread).map((i) => i.slug);
if (unread.length) bad.push(`price band advert not read for ${unread.join(', ')}`);
const diff = current ? compare(previous, current) : null;
// The night before's result.json sits beside its baseline report.
const before = a.previous ? json(join(dirname(a.previous), 'result.json')) : null;
const absence = current ? falseAbsence(current) : null;
const result = {
  generatedAt: new Date().toISOString(),
  ok: bad.length === 0,
  pagesOk: pageProblems.length === 0, // only such a night may be the next night's baseline
  problems: bad,
  pages: current ? { read: current.summary.pagesRead, expected: current.summary.currentIpos, base: current.summary.base } : null,
  comparedWith: previous?.summary?.date ?? null,
  counts: current ? counts(current) : null,
  changes: diff,
  newRows: [...(diff ? [...rowsFor(diff.newFailures, current), ...valueRows(before?.seenFlags ?? null, values)] : []), ...(openingRecord ? openingRows(openingRecord) : []), ...(absence ? falseAbsenceRows(before?.falseAbsence?.named, absence.named) : [])],
  falseAbsence: absence ?? before?.falseAbsence ?? null,
  opening: openingRecord,
  // Carried across a night the value check failed, so a value that went wrong then still gets its row.
  seenFlags: values.state === 'checked' ? values.flagged : (before?.seenFlags ?? null),
  values,
  // The workflow cannot read the tracker: the 07:30 IST routine compares these with state/current.
  versions: { prod: a['prod-sha'] || null, staging: a['staging-sha'] || null },
  anchorProblems,
  notLive: notLive(a['prod-sha']),
  switches,
};

const cells = (n) => `${n.shown} | ${n.proven} | ${n.unproven} | ${n.unmeasured}`;
const table = (head, rows) => [`| ${head} | Shown | Blank, proven | Blank, no proof | Not measurable |`, '|---|---|---|---|---|', ...Object.entries(rows).map(([k, n]) => `| ${k} | ${cells(n)} |`)];
const list = (rows, f) => (rows?.length ? rows.map((r) => `- ${f(r)}`) : ['- none']);
const md = [
  `# Nightly IPO page check, ${result.generatedAt}`,
  result.ok ? 'Result: the check ran in full.' : `Result: FAILED. ${bad.join('; ')}.`,
  result.pages ? `${result.pages.read} of ${result.pages.expected} current IPO pages read. Compared with: ${result.comparedWith ?? 'nothing (first night, so nothing counts as new)'}.` : 'No pages read.',
  ...(result.counts ? ['', ...table('All', { 'All cells': result.counts.total })] : []),
  '', '## Became blank', ...list(diff?.becameBlank, (c) => `${c.slug}: ${c.field} (${c.class})`),
  '', '## Filled', ...list(diff?.filled, (c) => `${c.slug}: ${c.field}`),
  '', '## Stored values that changed', ...list(diff?.changed, (c) => `${c.slug}: ${c.key} ${c.from.slice(0, 60)} -> ${String(c.to).slice(0, 60)}`),
  '', '## New failures (tracker rows)', ...list(result.newRows, (r) => `${r.id}: ${r.title}: ${r.newIpos.join(', ')}`),
  ...(a['opening-outcome'] ? ['', '## Opening in the next two days, compared with the advert', ...(openingRecord
    ? list(openingRecord.ipos, (i) => `${i.slug}: ${i.unread ? `NOT CHECKED (${i.unread})` : i.fields.map((f) => `${f.field} ${f.status}`).join(', ')}`)
    : ['- NOT CHECKED: the check did not finish'])] : []),
  '', '## Says "Not stated" but another source has a value',
  ...(absence
    ? [...list(absence.named, (n) => `${n.slug}: ${n.field} (${n.sources.join(' and ')} shows a value)`),
      `Other "Not stated" claims: ${absence.noOtherValue} where no source read shows a value, ${absence.notChecked} not checked (Chittorgarh not read). Exchange values are not read field by field.`]
    : ['- NOT CHECKED: no report']),
  '', '## Anchor investor tables', ...list(result.anchorProblems, (p) => p),
  '', '## Values against exchange and filing',
  ...(values.state === 'checked'
    ? [`- ${Object.entries(values.verdicts).map(([k, v]) => `${k} ${v}`).join(', ')}. Only "matches" is confirmed. No readable offer document for ${values.ipoWithoutDocument} IPOs; ${values.secondOpinionPages} comparison pages read.`, ...list(values.flagged, (r) => `${r.slug}: ${r.key} ${r.verdict}, shows ${r.shown} (${r.source}: ${r.note})`)]
    : [`- NOT CHECKED: ${values.why}`]),
  ...(values.state === 'checked' ? ['', '## Page rules', ...list(Object.entries(values.pageRules), ([rule, n]) => `${rule}: wrong ${n.wrong}, cannot tell ${n.cannot_tell}${n.failed ? `, RULE FAILED TO RUN on ${n.failed}` : ''}`)] : []),
  '', '## Built but not live',
  result.notLive.state === 'read' ? `- Merged to main, not on production (${result.notLive.prodSha}): ${result.notLive.mergedNotOnProd.map((n) => `#${n}`).join(', ') || 'none'}. Release row ${result.notLive.releaseRow}.` : `- NOT READ: ${result.notLive.why}`,
  ...(switches.state === 'read' ? [`- Switches that differ on production, as of the pre-flight of ${switches.asOf}:`, ...list(switches.differsFromStaging, (l) => l)] : [`- Switches NOT READ: ${switches.why}`]),
  ...(result.counts ? ['', '## By field', ...table('Field', result.counts.byField), '', '## By IPO', ...table('IPO', result.counts.byIpo)] : []),
].join('\n');

mkdirSync(a.out, { recursive: true });
writeFileSync(`${a.out}/result.json`, JSON.stringify(result, null, 1));
writeFileSync(`${a.out}/result.md`, `${md}\n`);
// The job log is what a cloud session can read: the whole list, not only tonight's new rows.
console.log(`FALSE_ABSENCE ${JSON.stringify(absence)}`);
console.log(JSON.stringify({ ok: result.ok, problems: bad, pages: result.pages, total: result.counts?.total ?? null, newRows: result.newRows.length }));
if (!result.ok) { console.error(`nightly page check FAILED: ${bad.join('; ')}`); process.exit(2); }
