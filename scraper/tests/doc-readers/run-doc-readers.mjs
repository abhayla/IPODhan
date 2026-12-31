// D32 test runner: runs the CURRENT document reader (scraper/scripts/extract_filing.py) on every document in
// manifest.json that has an answers file, prints a per-field score, and (with --check) fails when any field
// scores worse than baseline.json.
// Usage: node run-doc-readers.mjs [--ids a,b] [--jobs 3] [--check] [--update-baseline] [--out report.json]
//   --fetch-only        download every document into the cache and stop
//   --shard 2/6         read only that share of the documents
//   --merge <dir>       read no documents; combine the shard reports in <dir> (use with --check)
// Exit 1 = a field got worse. Exit 2 = documents were not obtained, so there is no accuracy verdict.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, rmSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { CACHE_DIR, fetchDocument } from './doc-fetch.mjs';
import { shardDocuments, mergeReports } from './doc-shard.mjs';
import { scoreDocument, aggregate, gate, flattenAmounts } from './doc-score.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const reader = path.resolve(here, '../../scripts/extract_filing.py');
const flag = (n) => process.argv.includes(`--${n}`);
const opt = (n, d) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : d);

const manifest = JSON.parse(readFileSync(path.join(here, 'manifest.json'), 'utf8'));
const only = opt('ids') ? new Set(opt('ids').split(',')) : null;
const jobs = Number(opt('jobs', '3'));
const outDir = path.join(CACHE_DIR, 'results');
mkdirSync(outDir, { recursive: true });

const answersFor = (id) => {
  const f = path.join(here, 'answers', `${id}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
};

function runReader(pdf, docType, timeoutMs = 45 * 60_000) {
  return new Promise((resolve) => {
    // install-order-ok: the workflow installs the reader's pip requirements (step 'Install the reader's dependencies') before this step; reader path is a fixed repo file (#1180)
    const child = spawn(process.env.PYTHON || 'python3', [reader, pdf, '--doc-type', docType], { env: { ...process.env, PYTHONIOENCODING: 'utf-8', EXTRACTOR_MAX_RSS_MB: process.env.EXTRACTOR_MAX_RSS_MB || '6000' } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        resolve({ ok: true, json: JSON.parse(stdout) });
      } catch {
        resolve({ ok: false, error: `reader exit ${code}, no JSON: ${stderr.split('\n').slice(-3).join(' | ')}` });
      }
    });
  });
}

const all = manifest.documents.filter((d) => (!only || only.has(d.id)) && Object.keys(answersFor(d.id)?.fields || {}).length > 0);
const [shardIndex, shardCount] = (opt('shard') || '1/1').split('/').map(Number);
const todo = shardDocuments(all, shardIndex, shardCount);

if (opt('shard') && flag('update-baseline')) throw new Error('--update-baseline needs every document: run it without --shard');

if (flag('fetch-only')) {
  // Every manifest document, answered or not: adding answers later must not need a new cache.
  const docs = [...manifest.documents, ...JSON.parse(readFileSync(path.join(here, 'anchor-letters.json'), 'utf8')).documents];
  const failed = [];
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < docs.length) {
      const entry = docs[i++];
      await fetchDocument(entry).catch((e) => failed.push(`${entry.id}: ${e.message}`));
    }
  }));
  // Drop files the manifest no longer names, so the CI cache does not grow with replaced documents.
  const wanted = new Set(docs.map((d) => `${d.sha256}.pdf`));
  for (const f of readdirSync(CACHE_DIR, { withFileTypes: true })) if (f.isFile() && /^[0-9a-f]{64}\.pdf$/.test(f.name) && !wanted.has(f.name)) rmSync(path.join(CACHE_DIR, f.name));
  for (const f of failed) console.log(`DOWNLOAD FAIL ${f}`);
  console.log(`${docs.length - failed.length}/${docs.length} documents cached`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `complete=${failed.length === 0}\n`);
  process.exit(0);
}

let perDoc = [];
let notes = [];
let downloadFailures = [];
let missing = [];
let next = 0;
async function worker() {
  while (next < todo.length) {
    const entry = todo[next++];
    const answers = flattenAmounts(answersFor(entry.id).fields);
    const started = Date.now();
    // --from-results re-scores the saved reader output (no PDFs, no reader run); used after a scoring change.
    const saved = path.join(outDir, `${entry.id}.json`);
    const reuse = flag('from-results') && existsSync(saved);
    let pdf;
    try {
      if (!reuse) pdf = await fetchDocument(entry);
    } catch (e) {
      // Not a reader result: never scored as MISSED or WRONG, and never a pass.
      downloadFailures.push({ id: entry.id, error: e.message });
      console.error(`download failed ${entry.id}`);
      continue;
    }
    try {
      const res = reuse ? { ok: true, json: JSON.parse(readFileSync(saved, 'utf8')) } : await runReader(pdf, entry.docType);
      if (!res.ok) throw new Error(res.error);
      const { page_texts, ...slim } = res.json;
      writeFileSync(path.join(outDir, `${entry.id}.json`), JSON.stringify(slim));
      perDoc.push({ id: entry.id, docType: entry.docType, segment: entry.segment, verdicts: scoreDocument(answers, res.json.fields, res.json.unit ?? res.json.fields?.unit?.value), status: res.json.extraction_status, seconds: Math.round((Date.now() - started) / 1000) });
    } catch (e) {
      // A document that cannot be read counts every expected field as MISSED, so it can never look like a pass.
      notes.push(`${entry.id}: ${e.message}`);
      perDoc.push({ id: entry.id, docType: entry.docType, segment: entry.segment, verdicts: Object.fromEntries(Object.keys(answers).map((f) => [f, 'MISSED'])), status: 'READER_FAILED' });
    }
    console.error(`done ${perDoc.length}/${todo.length} ${entry.id} ${Math.round((Date.now() - started) / 1000)}s`);
  }
}

if (opt('merge')) {
  const dir = opt('merge');
  const shards = readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith('.json')).map((f) => JSON.parse(readFileSync(path.join(dir, String(f)), 'utf8')));
  ({ perDoc, notes, downloadFailures, missing } = mergeReports(shards, all.map((d) => d.id)));
} else {
  await Promise.all(Array.from({ length: jobs }, worker));
}

const fields = aggregate(perDoc);
const report = { generatedAt: new Date().toISOString(), documents: perDoc.length, fields, perDoc: perDoc.sort((a, b) => a.id.localeCompare(b.id)), notes, downloadFailures };
const outFile = opt('out');
if (outFile) writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');

// The CI report is an artifact; the log alone must say which document gave a wrong value.
for (const d of perDoc) for (const [field, v] of Object.entries(d.verdicts)) if (v === 'WRONG' || v === 'FALSE_POSITIVE') console.log(`${v} ${d.id} ${field}`);
console.log('field'.padEnd(46), 'expected correct wrong missed score');
for (const [k, f] of Object.entries(fields).sort()) console.log(k.padEnd(46), String(f.expected).padStart(8), String(f.correct).padStart(7), String(f.wrong).padStart(5), String(f.missed).padStart(6), String(f.score).padStart(6));
const total = Object.values(fields).reduce((a, f) => ({ e: a.e + f.expected, c: a.c + f.correct }), { e: 0, c: 0 });
console.log(`TOTAL ${total.c}/${total.e} correct (${total.e ? Math.round((total.c / total.e) * 1000) / 10 : 0}%) over ${perDoc.length} documents`);
for (const n of notes) console.log(`NOTE ${n}`);
for (const d of downloadFailures) console.log(`DOWNLOAD FAIL ${d.id}: ${d.error}`);
for (const id of missing) console.log(`NOT RUN ${id}: no shard reported this document`);
const incomplete = downloadFailures.length + missing.length;

const baselinePath = path.join(here, 'baseline.json');
if (incomplete && (flag('check') || flag('update-baseline'))) {
  console.log(`NO VERDICT: ${downloadFailures.length} download failure(s), ${missing.length} document(s) not run. This is not a wrong value and not a pass; re-run the job.`);
  process.exit(2);
}
if (flag('update-baseline')) {
  writeFileSync(baselinePath, JSON.stringify({ updatedAt: new Date().toISOString().slice(0, 10), documents: perDoc.length, fields }, null, 2) + '\n');
  console.log('baseline written');
}
// A share with a download failure goes red itself, so "Re-run failed jobs" downloads and reads it again.
if (opt('shard') && downloadFailures.length) process.exitCode = 1;
if (flag('check')) {
  // A document the reader could not process is reported first and never passes.
  if (notes.length) console.log(`INFRA FAIL: ${notes.length} document(s) could not be read; their fields below count as MISSED`);
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')).fields;
  const failures = gate(baseline, fields);
  if (failures.length || notes.length) {
    console.log(`GATE FAIL: ${failures.length} field(s) got worse than baseline.json`);
    for (const f of failures) console.log(`  ${f}`);
    process.exit(1);
  }
  console.log('GATE PASS: no field is worse than baseline.json');
}
