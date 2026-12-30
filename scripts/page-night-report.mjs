#!/usr/bin/env node
// Nightly IPO page check (row E-nightly-page-check): compares tonight's page completeness report with the night
// before, lists what is built but not live, and writes one result file. Reads only; writes nothing but --out.
//
//   node scripts/page-night-report.mjs --current dir [--previous file] [--prod-sha sha] [--staging-sha sha] [--preflight-log file]
//     [--preflight-at ISO] [--values file] [--value-outcome success|failure]
//     [--baseline-lost reason] --out dir
//
// Exit 0 the check ran and covered every page; 2 it did not (missing report, short read). Gaps never fail the run.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { compare, counts, flagLines, mergedPrs, problems, rowsFor, valueCheck, valueRows } from './lib/page-night.mjs';

const { values: a } = parseArgs({
  options: Object.fromEntries(['current', 'previous', 'baseline-lost', 'value-outcome', 'prod-sha', 'staging-sha', 'preflight-log', 'preflight-at', 'values', 'out'].map((k) => [k, { type: 'string' }])),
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
const diff = current ? compare(previous, current) : null;
// The night before's result.json sits beside its baseline report.
const before = a.previous ? json(join(dirname(a.previous), 'result.json')) : null;
const result = {
  generatedAt: new Date().toISOString(),
  ok: bad.length === 0,
  pagesOk: pageProblems.length === 0, // only such a night may be the next night's baseline
  problems: bad,
  pages: current ? { read: current.summary.pagesRead, expected: current.summary.currentIpos, base: current.summary.base } : null,
  comparedWith: previous?.summary?.date ?? null,
  counts: current ? counts(current) : null,
  changes: diff,
  newRows: diff ? [...rowsFor(diff.newFailures, current), ...valueRows(before?.seenFlags ?? null, values)] : [],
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
console.log(JSON.stringify({ ok: result.ok, problems: bad, pages: result.pages, total: result.counts?.total ?? null, newRows: result.newRows.length }));
if (!result.ok) { console.error(`nightly page check FAILED: ${bad.join('; ')}`); process.exit(2); }
