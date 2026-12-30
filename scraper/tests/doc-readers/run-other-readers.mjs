// D32 / requirement 13.11: tries every document reader except extract_filing.py (run-doc-readers.mjs) on the test
// documents, and (with --check) fails when anything read correctly in other-baseline.json is no longer read so.
// Usage: node run-other-readers.mjs [--readers a,b] [--ids x,y] [--jobs 3] [--shard 2/4] [--merge <dir>]
//                                   [--check] [--update-baseline] [--out report.json]
// Exit 1 = a reading got worse or a reader failed. Exit 2 = documents were not obtained, so there is no verdict.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { CACHE_DIR, fetchDocument } from './doc-fetch.mjs';
import { shardDocuments } from './doc-shard.mjs';
import { FINANCIAL_METRICS, scoreFinancials, scorePageText, scoreCover, scoreExact, toBaseline, gateOther } from './other-scoring.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scraper = path.resolve(here, '../..');
const flag = (n) => process.argv.includes(`--${n}`);
const opt = (n, d) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : d);
const load = (f) => JSON.parse(readFileSync(path.join(here, f), 'utf8'));
const scratch = mkdtempSync(path.join(tmpdir(), 'other-readers-'));

function run(cmd, args, env = {}) {
  return new Promise((resolve, reject) => {
    // install-order-ok: only a reading job spawns, after its `npm ci` and pip install steps; the --merge job, which has neither, spawns nothing (#1180)
    const child = spawn(cmd, args, { cwd: scraper, env: { ...process.env, PYTHONIOENCODING: 'utf-8', EXTRACTOR_MAX_RSS_MB: process.env.EXTRACTOR_MAX_RSS_MB || '6000', ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-2000)));
    const timer = setTimeout(() => child.kill('SIGKILL'), 45 * 60_000);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${path.basename(args.find((a) => /\.(py|ts)$/.test(a)) || cmd)} exit ${code}: ${(stderr + stdout.slice(-300)).split('\n').slice(-4).join(' | ')}`));
    });
  });
}

// Each python reader takes the box lock of the live server; here every read gets its own.
let locks = 0;
const python = async (script, args) => JSON.parse(await run(process.env.PYTHON || 'python3', [path.join('scripts', script), ...args], { EXTRACTOR_BOX_LOCK: path.join(scratch, `lock-${locks++}`) }));
const tsReader = async (reader, input) => JSON.parse((await run(process.execPath, ['--import', 'tsx', path.join(here, 'read-ts-reader.ts'), reader, input])).split('@@RESULT@@')[1]);

/** Every reader, the documents it is tried on and how its reading is scored. The keys are the run record. */
export function cases() {
  const offer = load('manifest.json').documents.flatMap((d) => {
    const f = path.join(here, 'answers', `${d.id}.json`);
    return existsSync(f) ? [{ ...d, answers: JSON.parse(readFileSync(f, 'utf8')).fields }] : [];
  });
  const statedIn = (d, keys) => keys.some((k) => d.answers[k]?.status === 'STATED');
  const onCover = offer.filter((d) => d.answers.cin?.status === 'STATED' && d.answers.cin.page === 1);
  const list = [];
  const add = (reader, docs, read) => docs.forEach((d) => list.push({ reader, key: `${reader} ${d.id}`, id: d.id, doc: d, read }));

  add('extract_financials_pdf.py', offer.filter((d) => statedIn(d, Object.keys(FINANCIAL_METRICS))), async (d) =>
    scoreFinancials(d.answers, await python('extract_financials_pdf.py', [await fetchDocument(d), '--segment', d.segment === 'SME' ? 'SME' : 'MAINBOARD'])));
  add('read_corrigendum_pages.py', offer, async (d) => scorePageText(d.answers, (await python('read_corrigendum_pages.py', [await fetchDocument(d)])).pages));
  add('read_cover_ocr.py', onCover, async (d) => scoreCover(d.answers, (await python('read_cover_ocr.py', [await fetchDocument(d)])).pages[0]?.text));
  add('pdf-cover-text.ts', onCover, async (d) => scoreCover(d.answers, (await tsReader('cover-text', await fetchDocument(d))).text));
  add('anchor_report_text.py+anchor-report-parser.ts', load('anchor-letters.json').documents, async (d) => {
    const pages = path.join(scratch, `${d.id}.pages.json`);
    writeFileSync(pages, JSON.stringify(await python('anchor_report_text.py', [await fetchDocument(d)])));
    return scoreExact(d.answers, await tsReader('anchor', pages));
  });
  add('bse-circular-step.ts', load('notices.json').documents, async (d) => {
    const input = path.join(scratch, `${d.id}.json`);
    writeFileSync(input, JSON.stringify({ pdf: path.resolve(here, d.file), title: d.title, ipo: d.ipo }));
    return scoreExact(d.answers, await tsReader('notice', input));
  });
  return list;
}

async function main() {
  const readers = opt('readers') ? new Set(opt('readers').split(',')) : null;
  const ids = opt('ids') ? new Set(opt('ids').split(',')) : null;
  if (flag('update-baseline') && (opt('shard') || readers || ids)) throw new Error('--update-baseline needs every case: run it without --shard, --readers and --ids');
  const all = cases().filter((c) => (!readers || readers.has(c.reader)) && (!ids || ids.has(c.id)));
  if (!all.length) throw new Error('no case selected');

  let results = [];
  let notes = [];
  let downloadFailures = [];
  if (opt('merge')) {
    const dir = opt('merge');
    for (const f of readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith('.json'))) {
      const r = JSON.parse(readFileSync(path.join(dir, String(f)), 'utf8'));
      results.push(...r.results);
      notes.push(...r.notes);
      downloadFailures.push(...r.downloadFailures);
    }
  } else {
    mkdirSync(CACHE_DIR, { recursive: true });
    const [index, count] = (opt('shard') || '1/1').split('/').map(Number);
    // Every case of one document runs in one share, so a share downloads each document once.
    const docs = [...new Map(all.map((c) => [c.id, c.doc])).values()];
    const mine = new Set(shardDocuments(docs, index, count).map((d) => d.id));
    const todo = all.filter((c) => mine.has(c.id));
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const c = todo[next++];
        const started = Date.now();
        try {
          if (c.doc.sourceUrl) await fetchDocument(c.doc);
        } catch (e) {
          downloadFailures.push({ key: c.key, error: e.message });
          continue;
        }
        try {
          results.push({ key: c.key, verdicts: await c.read(c.doc) });
        } catch (e) {
          notes.push(`${c.key}: ${e.message}`);
          results.push({ key: c.key, verdicts: {} });
        }
        console.error(`done ${results.length}/${todo.length} ${c.key} ${Math.round((Date.now() - started) / 1000)}s`);
      }
    };
    await Promise.all(Array.from({ length: Number(opt('jobs', '3')) }, worker));
  }

  if (opt('out')) writeFileSync(opt('out'), JSON.stringify({ results, notes, downloadFailures }, null, 1) + '\n');

  // The run record: every reader and every document tried, readable from the log alone.
  const tried = {};
  for (const { key } of results) {
    const [reader, id] = key.split(' ');
    (tried[reader] ||= []).push(id);
  }
  for (const [reader, list] of Object.entries(tried)) console.log(`TRIED ${reader}: ${list.length} document(s): ${list.sort().join(', ')}`);
  for (const n of notes) console.log(`NOTE ${n}`);
  for (const d of downloadFailures) console.log(`DOWNLOAD FAIL ${d.key}: ${d.error}`);
  if (!flag('check') && !flag('update-baseline')) {
    for (const r of results) console.log(r.key, JSON.stringify(r.verdicts));
    return;
  }
  const seen = new Set([...results, ...downloadFailures].map((r) => r.key));
  const notRun = all.filter((c) => !seen.has(c.key));
  for (const c of notRun) console.log(`NOT RUN ${c.key}`);
  if (downloadFailures.length || notRun.length) {
    console.log(`NO VERDICT: ${downloadFailures.length} download failure(s), ${notRun.length} case(s) not run. Not a pass; re-run the job.`);
    process.exitCode = 2;
    return;
  }
  const baselinePath = path.join(here, 'other-baseline.json');
  if (flag('update-baseline')) {
    if (notes.length) throw new Error('a reader failed: fix it before writing a baseline');
    const lines = Object.entries(toBaseline(results)).map(([k, v]) => ` ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
    writeFileSync(baselinePath, `{\n${lines.join(',\n')}\n}\n`);
    console.log('baseline written');
    return;
  }
  let baseline = load('other-baseline.json');
  if (readers || ids) baseline = Object.fromEntries(Object.entries(baseline).filter(([k]) => all.some((c) => c.key === k)));
  const failures = gateOther(baseline, results);
  if (failures.length || notes.length) {
    console.log(`GATE FAIL: ${failures.length} reading(s) got worse, ${notes.length} reader failure(s)`);
    for (const f of failures) console.log(`  ${f}`);
    process.exitCode = 1;
    return;
  }
  console.log(`GATE PASS: nothing read worse than other-baseline.json (${results.length} cases)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
