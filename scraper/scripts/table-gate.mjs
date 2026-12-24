// Fail rules for score_tables.py in CI (row E-table-accuracy-ci). The scorer writes one JSON per document;
// this merges them and fails on any wrong cell, on a read rate under table-baseline.json, and on any document
// that was not scored. The 90% bar is reported, not enforced.
// Usage (from scraper/scripts): node table-gate.mjs --list [--shard 1/3] | --check <dir> [--out report.json] | --update-baseline <dir>
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { shardDocuments } from '../tests/doc-readers/doc-shard.mjs';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../tests/doc-readers');
const baselinePath = path.join(here, 'table-baseline.json');
const BAR = 0.9;
const TABLES = ['shareholding', 'peers'];

export function tableDocuments(index = 1, count = 1) {
  const manifest = JSON.parse(readFileSync(path.join(here, 'manifest.json'), 'utf8')).documents;
  const answered = new Set(readdirSync(path.join(here, 'table-answers')).map((f) => f.replace(/\.json$/, '')));
  return shardDocuments(manifest.filter((d) => answered.has(d.id)), index, count).map((d) => d.id);
}

export const readRate = (t) => {
  const cells = t.correct + t.missed + t.wrong;
  return cells ? t.correct / cells : 0;
};

export function mergeTableReports(reports, expectedIds) {
  const tables = Object.fromEntries(TABLES.map((n) => [n, { correct: 0, missed: 0, wrong: 0, cells: 0 }]));
  const errors = [];
  const misses = [];
  for (const r of reports) {
    if (r.error) {
      errors.push(`${r.docId}: ${r.error}`);
      continue;
    }
    for (const name of TABLES) {
      for (const k of ['correct', 'missed', 'wrong']) {
        tables[name][k] += r.tables[name][k];
        tables[name].cells += r.tables[name][k];
      }
    }
    if (r.misses.length) misses.push(`${r.docId} | ${r.misses.join('; ')}`);
  }
  const seen = new Set(reports.map((r) => r.docId));
  return { tables, errors, misses, unscored: expectedIds.filter((id) => !seen.has(id)) };
}

export function tableGate(baseline, merged) {
  const failures = [...merged.errors];
  if (merged.unscored.length) failures.push(`not scored: ${merged.unscored.join(', ')}`);
  for (const name of TABLES) {
    const now = merged.tables[name];
    const was = baseline[name];
    if (!now.cells) failures.push(`${name}: no cells scored`);
    if (now.wrong) failures.push(`${name}: ${now.wrong} wrong cell(s)`);
    if (now.cells && readRate(now) < readRate(was) - 1e-9) {
      failures.push(`${name}: read rate fell, ${was.correct}/${was.cells} -> ${now.correct}/${now.cells}`);
    }
  }
  return failures;
}

function main(argv) {
  const opt = (n) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
  if (argv.includes('--list')) {
    const [index, count] = (opt('shard') || '1/1').split('/').map(Number);
    console.log(tableDocuments(index, count).join('\n'));
    return 0;
  }
  const update = argv.includes('--update-baseline');
  const dir = opt(update ? 'update-baseline' : 'check');
  if (!dir) throw new Error('need --list, --check <dir> or --update-baseline <dir>');
  const reports = readdirSync(dir, { recursive: true })
    .filter((f) => String(f).endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(path.join(dir, String(f)), 'utf8')));
  const merged = mergeTableReports(reports, tableDocuments());
  for (const line of merged.misses) console.log(line);
  console.log('table'.padEnd(14), 'cells correct missed wrong  read');
  for (const name of TABLES) {
    const t = merged.tables[name];
    console.log(name.padEnd(14), String(t.cells).padStart(5), String(t.correct).padStart(7), String(t.missed).padStart(6), String(t.wrong).padStart(5), `${(100 * readRate(t)).toFixed(1)}%`.padStart(6));
  }
  const share = readRate(merged.tables.shareholding);
  console.log(`Shareholding bar ${100 * BAR}% (ENABLE_SHAREHOLDING_BLOCK): ${share >= BAR ? 'MET' : 'NOT MET'} at ${(100 * share).toFixed(1)}%`);
  if (opt('out')) writeFileSync(opt('out'), JSON.stringify(merged, null, 2) + '\n');
  if (update) {
    if (merged.errors.length || merged.unscored.length) {
      console.log(`baseline NOT written: ${[...merged.errors, ...merged.unscored].join('; ')}`);
      return 1;
    }
    writeFileSync(baselinePath, JSON.stringify({ updatedAt: new Date().toISOString().slice(0, 10), tables: merged.tables }, null, 2) + '\n');
    console.log('baseline written');
    return 0;
  }
  const failures = tableGate(JSON.parse(readFileSync(baselinePath, 'utf8')).tables, merged);
  if (failures.length) {
    console.log('GATE FAIL');
    for (const f of failures) console.log(`  ${f}`);
    return 1;
  }
  console.log('GATE PASS: no wrong cell, and no table reads less than table-baseline.json');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
