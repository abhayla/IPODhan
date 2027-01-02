// Requirement 14.8: the two browser-test lists release-brief.mjs reads (--tests-prod, --tests-candidate) are made by a
// workflow run (test.yml, inputs candidate + live). A list has the shape the hand run wrote:
// {sha, listed, declared_skipped, results:[{size, name, status}]}, plus tests_from when a main commit was named, and then
// not_in_tests_commit: [{size, name, renamed_to?}], the tests this version has and that commit does not (they did not run). `listed` comes from `playwright test --list`, not
// from the run's own report, so a run that stopped early shows tests that never ran instead of a shorter list.
//
//   convert --listing <list.json> --run <report.json> --sha <sha> --out <file>
//           [--tests-from <sha> --own-listing <list.json of the version's own tests> [--renames <git name-status>]]
//   pack <side> <file>                     prints the list into the job log (artifacts cannot be downloaded from cloud)
//   fetch --run <run id> --candidate <sha> --live <sha> --out <dir> [--tests-from <sha>]
//     writes <dir>/live.json, <dir>/candidate.json and <dir>/candidate-full-run.log (the full_run_log the repeat rule
//     for unstable tests reads, release-repeat-runs.mjs). Reads each job's whole log: `gh run view --log` cuts it.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const SIDES = ['live', 'candidate'];
const REPO = 'abhayla/IPODhan';
const WORKFLOW = '.github/workflows/test.yml';
const SHA = /^[0-9a-f]{40}$/;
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

/** The version's own tests that the named commit does not have. `renamed_to` only for a file rename git reported. */
function leftOut(own, named, renames) {
  if (own.errors?.length) throw new Error(`the listing of the version's own tests reported an error: ${own.errors[0].message}`);
  const ownTests = testsOf(own);
  if (!ownTests.size) throw new Error("the listing of the version's own tests names no test");
  const files = new Map([...renames.matchAll(/^R\d*\tweb\/tests\/e2e\/([^\t\n]+)\tweb\/tests\/e2e\/([^\t\n]+)$/gm)].map(([, from, to]) => [from, to]));
  const out = [];
  for (const [key, { size, name }] of ownTests) {
    if (named.has(key)) continue;
    const at = name.indexOf(' > ');
    const to = files.get(name.slice(0, at));
    const moved = to ? `${to}${name.slice(at)}` : '';
    out.push({ size, name, ...(named.has(`${size} | ${moved}`) ? { renamed_to: moved } : {}) });
  }
  return out.sort((a, b) => `${a.size} | ${a.name}`.localeCompare(`${b.size} | ${b.name}`));
}

function printLeftOut(label, list) {
  if (!list.not_in_tests_commit?.length) return;
  console.log(`${label}: ${list.not_in_tests_commit.length} test(s) of this version are not in the named tests commit and did not run:`);
  for (const r of list.not_in_tests_commit) console.log(`  ${r.size} | ${r.name}${r.renamed_to ? ` (renamed to ${r.renamed_to})` : ''}`);
}

export function buildList({ run, listing, sha, testsFrom, ownListing, renames = '' }) {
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
  const left = ownListing ? { not_in_tests_commit: leftOut(ownListing, listedTests, renames) } : {};
  const errors = (run.errors ?? []).map((e) => String(e.message ?? e).split('\n')[0].slice(0, 200));
  return { sha, ...(testsFrom ? { tests_from: testsFrom, ...left } : {}), listed: results.length, declared_skipped: skipped, ...(errors.length ? { run_errors: errors } : {}), results };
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

export function unpack(log, sides = SIDES) {
  const parts = {};
  const sums = {};
  for (const [, side, word, sum] of log.matchAll(/E2E-LIST (live|candidate) ([A-Za-z0-9+/=]+)(?: ([0-9a-f]{64}))?[ \t]*\r?$/gm)) {
    if (word === 'BEGIN') parts[side] = [];
    else if (word === 'END') sums[side] = sum;
    else parts[side]?.push(word);
  }
  const lists = {};
  for (const side of sides) {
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

// Only test.yml on main builds the sample data and the lists with reviewed tools; its run name carries the candidate.
function refusal(run, candidate) {
  if (run.repository?.full_name !== REPO || run.head_repository?.full_name !== REPO) return 'it is from another repository';
  if (run.path !== WORKFLOW) return `it is a run of another workflow (${run.path})`;
  if (run.event !== 'workflow_dispatch') return `it was not started by hand (${run.event})`;
  if (run.head_branch !== 'main') return `it was not started on main (${run.head_branch})`;
  if (run.display_title !== `Release browser tests ${candidate}`) return `it tested another commit (${run.display_title})`;
  if (run.status !== 'completed') return `it has not ended (${run.status})`;
  return null;
}

const gh = (path) => execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

export function fetchLists({ runId, candidate, live, out, testsFrom }, api = gh) {
  if (!/^\d+$/.test(runId)) throw new Error(`not a run id: ${runId}`);
  const want = { live, candidate };
  for (const side of SIDES) if (!SHA.test(want[side])) throw new Error(`--${side} needs a full 40-character sha`);
  const at = `repos/${REPO}/actions`;
  const why = refusal(JSON.parse(api(`${at}/runs/${runId}`)), candidate);
  if (why) throw new Error(`run ${runId} is refused: ${why}`);
  const { jobs } = JSON.parse(api(`${at}/runs/${runId}/jobs?per_page=100`));
  const lists = {};
  const logs = {};
  for (const side of SIDES) {
    const job = jobs.find((j) => j.name === `Release browser tests (${side})`);
    if (!job) throw new Error(`run ${runId} has no ${side} job`);
    logs[side] = api(`${at}/jobs/${job.id}/logs`);
    lists[side] = unpack(logs[side], [side])[side];
    if (lists[side].sha !== want[side]) throw new Error(`the ${side} list is for another commit: ${lists[side].sha}, not ${want[side]}`);
    const unfinished = incomplete(lists[side]);
    if (unfinished) throw new Error(`the ${side} list is not a finished run: ${unfinished}`);
  }
  // One set of tests judges both versions, and it is the one the caller asked for.
  const [liveFrom, candidateFrom] = SIDES.map((side) => lists[side].tests_from);
  if (liveFrom !== candidateFrom) throw new Error(`the two lists took their tests from different commits: live ${liveFrom ?? 'its own'}, candidate ${candidateFrom ?? 'its own'}`);
  if (testsFrom && candidateFrom !== testsFrom) throw new Error(`the lists did not take their tests from ${testsFrom} but from ${candidateFrom ?? 'each version itself'}`);
  for (const side of SIDES) {
    if (candidateFrom && !Array.isArray(lists[side].not_in_tests_commit)) throw new Error(`the ${side} list does not say which of the version's tests the named commit left out`);
  }
  mkdirSync(out, { recursive: true });
  const files = SIDES.map((side) => [`${side}.json`, JSON.stringify(lists[side]), `${lists[side].sha}, ${lists[side].listed} tests`]);
  files.push(['candidate-full-run.log', logs.candidate.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /gm, ''), 'full_run_log for --repeat-runs']);
  for (const [name, text, note] of files) {
    writeFileSync(join(out, name), text);
    console.log(`${join(out, name)}: ${note}`);
  }
  if (candidateFrom) console.log(`both lists took their browser tests and sample data from ${candidateFrom}`);
  for (const side of SIDES) printLeftOut(side, lists[side]);
}

function main([command, ...rest]) {
  const arg = (name) => {
    const at = rest.indexOf(`--${name}`);
    if (at < 0 || !rest[at + 1]) throw new Error(`--${name} is required`);
    return rest[at + 1];
  };
  // An empty value is a caller whose variable was not set: taking it as "not given" would change which tests are judged.
  const optional = (name) => {
    const at = rest.indexOf(`--${name}`);
    if (at < 0) return '';
    if (!rest[at + 1] || rest[at + 1].startsWith('--')) throw new Error(`--${name} is given without a value`);
    return rest[at + 1];
  };
  const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
  if (command === 'convert') {
    const testsFrom = optional('tests-from');
    const own = optional('own-listing');
    const renames = optional('renames');
    if (testsFrom && !own) throw new Error('--tests-from needs --own-listing: without it a test the named commit dropped is not seen');
    const list = buildList({ run: json(arg('run')), listing: json(arg('listing')), sha: arg('sha'), testsFrom, ownListing: own ? json(own) : null, renames: renames ? readFileSync(renames, 'utf8') : '' });
    writeFileSync(arg('out'), JSON.stringify(list));
    const count = (status) => list.results.filter((r) => r.status === status).length;
    console.log(`${list.sha}: listed ${list.listed}, passed ${count('passed')}, failed ${count('failed')}, flaky ${count('flaky')}, declared skips ${list.declared_skipped}`);
    printLeftOut(list.sha, list);
    const why = incomplete(list);
    if (why) throw new Error(`not a finished run: ${why}`);
  } else if (command === 'pack') {
    console.log(pack(rest[0], json(rest[1])));
  } else if (command === 'fetch') {
    fetchLists({ runId: arg('run'), candidate: arg('candidate'), live: arg('live'), out: arg('out'), testsFrom: optional('tests-from') });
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
