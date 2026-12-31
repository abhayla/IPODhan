// Requirement 14.8: the two browser-test lists release-brief.mjs reads (--tests-prod, --tests-candidate) are made by a
// workflow run (test.yml, inputs candidate + live). A list has the shape the hand run wrote:
// {sha, listed, declared_skipped, results:[{size, name, status}]}. `listed` comes from `playwright test --list`, not
// from the run's own report, so a run that stopped early shows tests that never ran instead of a shorter list.
//
//   convert --listing <list.json> --run <report.json> --sha <sha> --out <file>
//   pack <side> <file>                     prints the list into the job log (artifacts cannot be downloaded from cloud)
//   fetch --run <run id> --out <dir>       writes <dir>/live.json and <dir>/candidate.json from that log
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const SIDES = ['live', 'candidate'];
const RAN = new Set(['passed', 'failed', 'flaky']);

function testsOf(report) {
  const out = new Map();
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests) {
        const size = t.projectName === 'phone-360' ? 'phone' : 'desktop';
        const name = `${spec.file} > ${[...titles, spec.title].join(' > ')}`;
        out.set(`${size} | ${name}`, { size, name, test: t });
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title]);
  };
  for (const suite of report.suites ?? []) walk(suite, []);
  return out;
}

const declaredSkip = (t) =>
  (t.annotations ?? []).some((a) => a.type === 'skip' || a.type === 'fixme') && (t.results ?? []).every((r) => r.status === 'skipped');

function statusOf(t) {
  const last = t?.results?.at(-1)?.status;
  if (!last || last === 'skipped' || last === 'interrupted') return 'not-run';
  if (t.status === 'flaky') return 'flaky';
  return t.status === 'expected' ? 'passed' : 'failed';
}

export function buildList({ run, listing, sha }) {
  if (listing.errors?.length) throw new Error(`the test listing reported an error: ${listing.errors[0].message}`);
  const listedTests = testsOf(listing);
  if (!listedTests.size) throw new Error('the test listing names no test');
  const ran = testsOf(run);
  const results = [];
  let skipped = 0;
  for (const [key, { size, name, test }] of listedTests) {
    const got = ran.get(key)?.test;
    if (declaredSkip(got?.results?.length ? got : test)) skipped += 1;
    else results.push({ size, name, status: statusOf(got) });
  }
  const errors = (run.errors ?? []).map((e) => String(e.message ?? e).split('\n')[0].slice(0, 200));
  return { sha, listed: results.length, declared_skipped: skipped, ...(errors.length ? { run_errors: errors } : {}), results };
}

/** Why this list is not a finished run, or null. */
export function incomplete(list) {
  if (list.run_errors?.length) return `the run reported an error: ${list.run_errors[0]}`;
  const ran = list.results.filter((r) => RAN.has(r.status)).length;
  return ran < list.listed ? `${ran} test(s) ran of ${list.listed} listed` : null;
}

export function pack(side, list) {
  const json = JSON.stringify(list);
  const body = gzipSync(json).toString('base64').match(/.{1,200}/g);
  const sum = createHash('sha256').update(json).digest('hex');
  return [`E2E-LIST ${side} BEGIN`, ...body.map((b) => `E2E-LIST ${side} ${b}`), `E2E-LIST ${side} END ${sum}`].join('\n');
}

export function unpack(log) {
  const parts = {};
  const sums = {};
  for (const [, side, word, sum] of log.matchAll(/E2E-LIST (live|candidate) ([A-Za-z0-9+/=]+)(?: ([0-9a-f]{64}))?[ \t]*\r?$/gm)) {
    if (word === 'BEGIN') parts[side] = [];
    else if (word === 'END') sums[side] = sum;
    else parts[side]?.push(word);
  }
  const lists = {};
  for (const side of SIDES) {
    if (!parts[side] || !sums[side]) throw new Error(`the log has no list for ${side}`);
    let json;
    try {
      json = gunzipSync(Buffer.from(parts[side].join(''), 'base64')).toString('utf8');
    } catch (e) {
      throw new Error(`the ${side} list in the log is cut or damaged: ${e.message}`);
    }
    if (createHash('sha256').update(json).digest('hex') !== sums[side]) throw new Error(`the ${side} list in the log does not match its checksum`);
    lists[side] = JSON.parse(json);
  }
  return lists;
}

function main([command, ...rest]) {
  const arg = (name) => {
    const at = rest.indexOf(`--${name}`);
    if (at < 0 || !rest[at + 1]) throw new Error(`--${name} is required`);
    return rest[at + 1];
  };
  const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
  if (command === 'convert') {
    const list = buildList({ run: json(arg('run')), listing: json(arg('listing')), sha: arg('sha') });
    writeFileSync(arg('out'), JSON.stringify(list));
    const count = (status) => list.results.filter((r) => r.status === status).length;
    console.log(`${list.sha}: listed ${list.listed}, passed ${count('passed')}, failed ${count('failed')}, flaky ${count('flaky')}, declared skips ${list.declared_skipped}`);
    const why = incomplete(list);
    if (why) throw new Error(`not a finished run: ${why}`);
  } else if (command === 'pack') {
    console.log(pack(rest[0], json(rest[1])));
  } else if (command === 'fetch') {
    const out = arg('out');
    const log = execFileSync('gh', ['run', 'view', arg('run'), '-R', 'abhayla/IPODhan', '--log'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    const lists = unpack(log);
    mkdirSync(out, { recursive: true });
    for (const side of SIDES) {
      writeFileSync(join(out, `${side}.json`), JSON.stringify(lists[side]));
      console.log(`${join(out, `${side}.json`)}: ${lists[side].sha}, ${lists[side].listed} tests${incomplete(lists[side]) ? ` — NOT a finished run: ${incomplete(lists[side])}` : ''}`);
    }
  } else throw new Error('usage: release-e2e-lists.mjs convert|pack|fetch');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
