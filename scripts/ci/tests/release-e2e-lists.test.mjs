// Requirement 14.8: the two browser-test lists of a release come from a workflow run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildList, fetchLists, incomplete, pack, unpack } from '../release-e2e-lists.mjs';
import { judgeTests } from '../release-d178.mjs';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const SIZE = { chromium: 'desktop', 'phone-360': 'phone' };

// The shape of Playwright's JSON report: file suite > describe suite > spec > one test per project.
function report(tests, { errors = [] } = {}) {
  const specs = new Map();
  for (const [title, project, status, extra = {}] of tests) {
    if (!specs.has(title)) specs.set(title, { title, file: 'a.spec.ts', tests: [] });
    specs.get(title).tests.push({
      projectName: project,
      status: status === 'failed' ? 'unexpected' : status === 'flaky' ? 'flaky' : status === 'passed' ? 'expected' : 'skipped',
      annotations: extra.annotations ?? [],
      results: status === 'none' ? [] : [{ status: status === 'flaky' ? 'passed' : status }],
    });
  }
  return { errors, suites: [{ title: 'a.spec.ts', suites: [{ title: 'Group', specs: [...specs.values()] }] }] };
}
const listing = (tests) => report(tests.map(([t, p, , extra]) => [t, p, 'none', extra]));
const run = (statuses) => Object.keys(SIZE).flatMap((p) => Object.entries(statuses).map(([t, s]) => [t, p, s]));
const make = (sha, tests, opts) => buildList({ run: report(tests, opts), listing: listing(tests), sha });
const judge = (prod, cand, over = {}) => judgeTests({ prod, cand, prodSha: OLD, candidate: NEW, known: [], lastOld: 'none', ...over });

test('a list names each test as the hand run did, at both sizes, for the sha it ran', () => {
  const list = make(NEW, run({ t1: 'passed', t2: 'failed' }));
  assert.equal(list.sha, NEW);
  assert.equal(list.listed, 4);
  assert.deepEqual(list.results[0], { size: 'desktop', name: 'a.spec.ts > Group > t1', status: 'passed' });
  assert.deepEqual([...new Set(list.results.map((r) => r.size))].sort(), ['desktop', 'phone']);
  assert.equal(incomplete(list), null);
});

test('a skip declared in the code is counted, not listed', () => {
  const skip = { annotations: [{ type: 'skip' }] };
  const tests = [...run({ t1: 'passed' }), ['t2', 'chromium', 'skipped', skip]];
  const list = make(NEW, tests);
  assert.equal(list.declared_skipped, 1);
  assert.equal(list.listed, 2);
});

test('a run cut off early is refused: tests the listing names but the report lacks did not run', () => {
  const all = run({ t1: 'passed', t2: 'passed' });
  const cut = buildList({ run: report(all.filter(([t]) => t === 't1')), listing: listing(all), sha: NEW });
  assert.equal(cut.listed, 4);
  assert.equal(cut.results.filter((r) => r.status === 'not-run').length, 2);
  assert.match(incomplete(cut), /2 test\(s\) ran of 4/);
  assert.equal(judge(make(OLD, all), cut).ok, false);
});

test('a run that reported its own errors is refused even when every test has a result', () => {
  const broken = make(NEW, run({ t1: 'passed' }), { errors: [{ message: 'Timed out waiting 6600s for the entire test run' }] });
  assert.match(incomplete(broken), /reported an error/);
  const got = judge(make(OLD, run({ t1: 'passed' })), broken);
  assert.equal(got.ok, false);
  assert.match(got.lines.join('\n'), /the candidate: the run reported an error/);
});

test('a listing that failed to load is not a list', () => {
  const bad = report([], { errors: [{ message: 'SyntaxError in b.spec.ts' }] });
  assert.throws(() => buildList({ run: report(run({ t1: 'passed' })), listing: bad, sha: NEW }), /listing/);
});

test('a test failing on both versions is told apart from one failing only on the new version', () => {
  const prod = make(OLD, run({ t1: 'failed', t2: 'passed' }));
  const got = judge(prod, make(NEW, run({ t1: 'failed', t2: 'failed' })));
  const text = got.lines.join('\n');
  assert.match(text, /newly broken.*desktop \| a\.spec\.ts > Group > t2/);
  assert.match(text, /fails on both, without a cause.*t1/);
  assert.doesNotMatch(text, /newly broken.*t1/);
});

test('both lists travel through a job log and come back unchanged; a cut log is refused', () => {
  const live = make(OLD, run({ t1: 'passed' }));
  const cand = make(NEW, run({ t1: 'failed' }));
  const prefix = (text) => text.split('\n').map((l) => `job\tstep\t2026-12-31T12:00:00.0000000Z ${l}`).join('\n');
  const log = `${prefix(pack('live', live))}\nother noise\n${prefix(pack('candidate', cand))}\n`;
  assert.deepEqual(unpack(log), { live, candidate: cand });
  const lines = log.split('\n');
  lines.splice(2, 1);
  assert.throws(() => unpack(lines.join('\n')), /candidate|live/);
  assert.throws(() => unpack(prefix(pack('live', live))), /no list for candidate/);
});

// production-verification.spec.ts defaults to https://ipodhan.com, which would judge the live site on both sides.
test('the release browser job points every browser test at the version it built', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/test.yml', import.meta.url), 'utf8');
  const job = workflow.slice(workflow.indexOf('  release-browser:'), workflow.indexOf('\n  lint:'));
  assert.match(job, /Run the browser tests to the end[\s\S]*PROD_BASE_URL: http:\/\/localhost:3000/);
});

const releaseWorkflow = () => readFileSync(new URL('../../../.github/workflows/test.yml', import.meta.url), 'utf8');
const releaseJob = () => {
  const workflow = releaseWorkflow();
  return workflow.slice(workflow.indexOf('  release-browser:'), workflow.indexOf('\n  lint:'));
};

// W2 of review 20261231-R-2569-1: the job runs the code of the sha it is given. The step's own shell is run here.
test('only a commit on a branch of this repository may be tested', () => {
  const step = releaseJob().split('- name: Check the version is on a branch of this repository')[1].split('      - name:')[0];
  const script = step.split('run: |\n')[1].split('\n').map((l) => l.slice(10)).join('\n');
  const root = mkdtempSync(join(tmpdir(), 'onbranch-'));
  const dir = join(root, 'tools');
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  const commit = (message) => (git('commit', '-q', '--allow-empty', '-m', message), git('rev-parse', 'HEAD'));
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  const older = commit('older');
  const onMain = commit('on main');
  git('update-ref', 'refs/remotes/origin/main', onMain);
  git('checkout', '-q', '-b', 'rel');
  const onRelease = commit('on a release branch');
  git('update-ref', 'refs/remotes/origin/release/prod-2026-12-31', onRelease);
  git('checkout', '-q', '--detach', onMain);
  const fork = commit('head of a pull request from a fork');
  git('update-ref', 'refs/pull/1/head', fork);
  git('tag', 'v-fork', fork);
  const exit = (sha) => spawnSync('bash', ['-e', '-c', script], { cwd: root, env: { ...process.env, SHA: sha } }).status;
  for (const sha of [older, onMain, onRelease]) assert.equal(exit(sha), 0);
  assert.equal(exit(fork), 1);
  assert.equal(exit('c'.repeat(40)), 1);
});

test('the release browser job checks the branch before it takes the code, writes no shared cache and only reads', () => {
  const job = releaseJob();
  const check = job.indexOf('- name: Check the version is on a branch of this repository');
  assert.ok(check > 0 && check < job.indexOf('- name: Checkout the version to test'));
  assert.match(job.slice(0, check), /path: tools\s+fetch-depth: 0/);
  assert.doesNotMatch(job, /^\s*cache(-dependency-path)?:|actions\/cache/m);
  assert.match(job, /permissions:\s+contents: read\n(?! {6}\S)/);
});

// W1: what `fetch` accepts. The GitHub answers are stubbed; the logs are what a job log really looks like.
const UNSTABLE = 'desktop | a.spec.ts > Group > t2';
const failureReport = (title) => `  1) [chromium] › tests/e2e/a.spec.ts:5:7 › Group › ${title} ──────

    Error: expect(received).toBe(expected)

    > 7 |     expect(seen).toBe(true);
        |                  ^
        at /home/runner/work/IPODhan/IPODhan/app/web/tests/e2e/a.spec.ts:7:18
`;
const jobLog = (side, list, noise = '') =>
  `\uFEFF${`${noise}${pack(side, list)}`.split('\n').map((l) => `2026-12-31T13:33:51.1307008Z ${l}`).join('\n')}\n`;

function github({ run = {}, live, cand, candNoise = '' }) {
  const answers = {
    'runs/1': JSON.stringify({ path: '.github/workflows/test.yml', event: 'workflow_dispatch', status: 'completed', head_branch: 'main', display_title: `Release browser tests ${NEW}`, repository: { full_name: 'abhayla/IPODhan' }, head_repository: { full_name: 'abhayla/IPODhan' }, ...run }),
    'runs/1/jobs?per_page=100': JSON.stringify({ jobs: [{ id: 11, name: 'Release browser tests (live)' }, { id: 12, name: 'Release browser tests (candidate)' }] }),
    'jobs/11/logs': jobLog('live', live),
    'jobs/12/logs': jobLog('candidate', cand, candNoise),
  };
  return (path) => {
    const answer = answers[path.replace('repos/abhayla/IPODhan/actions/', '')];
    if (answer === undefined) throw new Error(`HTTP 404: ${path}`);
    return answer;
  };
}
const fetchInto = (api, over = {}) => {
  const out = join(mkdtempSync(join(tmpdir(), 'fetch-')), 'out');
  return { out, go: () => fetchLists({ runId: '1', candidate: NEW, live: OLD, out, ...over }, api) };
};
const LIVE = make(OLD, run({ t1: 'passed', t2: 'passed' }));
const CAND = make(NEW, run({ t1: 'passed', t2: 'passed' }));

test('fetch writes both lists of a finished run of this workflow for the two commits asked for', () => {
  const { out, go } = fetchInto(github({ live: LIVE, cand: CAND }));
  go();
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'live.json'), 'utf8')), LIVE);
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'candidate.json'), 'utf8')), CAND);
});

test('fetch refuses a run of another workflow, repository, branch or commit, and writes nothing', () => {
  const refused = [
    [{ path: '.github/workflows/ci.yml' }, /another workflow/],
    [{ repository: { full_name: 'someone/IPODhan' } }, /another repository/],
    [{ head_repository: { full_name: 'someone/IPODhan' } }, /another repository/],
    [{ event: 'pull_request' }, /not started by hand/],
    [{ head_branch: 'claude/x' }, /not started on main/],
    [{ status: 'in_progress' }, /has not ended/],
    [{ display_title: `Release browser tests ${'c'.repeat(40)}` }, /another commit/],
    [{ display_title: 'Test Suite' }, /another commit/],
  ];
  for (const [over, why] of refused) {
    const { out, go } = fetchInto(github({ run: over, live: LIVE, cand: CAND }));
    assert.throws(go, why);
    assert.equal(existsSync(out), false);
  }
  const otherLive = fetchInto(github({ live: make('c'.repeat(40), run({ t1: 'passed' })), cand: CAND }));
  assert.throws(otherLive.go, /live list is for another commit/);
  assert.throws(fetchInto(github({ live: LIVE, cand: CAND }), { runId: '../2' }).go, /run id/);
});

test('fetch exits red on an unfinished list and writes nothing', () => {
  const cut = make(NEW, run({ t1: 'passed' }), { errors: [{ message: 'Timed out' }] });
  const { out, go } = fetchInto(github({ live: LIVE, cand: cut }));
  assert.throws(go, /candidate list is not a finished run/);
  assert.equal(existsSync(out), false);
});

// W3: an unstable test goes through the repeat rule (release-repeat-runs.mjs), which needs the full run's log.
test('the full-run log fetch writes lets the repeat rule read an unstable test as unstable, never as passed', () => {
  const cand = make(NEW, run({ t1: 'passed', t2: 'failed' }));
  const noise = `\u001b[1A\u001b[2K${failureReport('t2')}\n  1 failed\n  3 passed (1.0m)\n`;
  const { out, go } = fetchInto(github({ live: LIVE, cand, candNoise: noise }));
  go();
  const log = (sha, failed) =>
    `E2E-SHA ${sha}\nRunning 100 tests using 3 workers\n  ✓ [chromium] › tests/e2e/a.spec.ts:5:7 › Group › t2\n${Array.from({ length: failed }, () => failureReport('t2')).join('')}  ${failed} failed\n  ${100 - failed} passed (2.0m)\n`;
  const files = { full: readFileSync(join(out, 'candidate-full-run.log'), 'utf8'), live: log(OLD, 5), cand: log(NEW, 6) };
  const input = { tests: [{ test: UNSTABLE, cause: 'back button races the page', row: 'E-x', owner: 'Coordinator', full_run_log: 'full', logs: { [OLD]: ['live'], [NEW]: ['cand'] } }] };
  const repeat = { input, read: (f) => files[f] };
  const phonePassed = cand.results.map((r) => (r.size === 'phone' && r.name.endsWith('t2') ? { ...r, status: 'passed' } : r));
  const got = judge(LIVE, { ...cand, results: phonePassed }, { repeat });
  assert.equal(got.ok, true, got.lines.join('\n'));
  assert.match(got.lines.join('\n'), /fails on both by repeat runs: desktop \| a\.spec\.ts > Group > t2/);
  assert.match(got.lines.join('\n'), /fixed since production: 0/);
  // The phone-size failure of the same test has no repeat runs: it stays a new failure.
  const real = judge(LIVE, cand, { repeat });
  assert.equal(real.ok, false);
  assert.match(real.lines.join('\n'), /newly broken.*phone \| a\.spec\.ts > Group > t2/);
});

// E-release-scan-1930: a named main commit gives BOTH versions their browser tests and sample data.
const PICKED = ['web/tests/e2e/a.spec.ts', 'scripts/ci/release-e2e/seed.dump', 'scripts/tests/refresh-sample-dates.sql'];
function history() {
  const repo = mkdtempSync(join(tmpdir(), 'tests-from-'));
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  const commit = (text, files = PICKED) => {
    for (const f of [...files, 'web/app/page.tsx']) {
      mkdirSync(dirname(join(repo, f)), { recursive: true });
      writeFileSync(join(repo, f), text);
    }
    git('add', '-A');
    git('commit', '-q', '-m', text);
    return git('rev-parse', 'HEAD');
  };
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const live = commit('live');
  const candidate = commit('candidate');
  const repaired = commit('repaired');
  git('update-ref', 'refs/remotes/origin/main', repaired);
  git('checkout', '-q', '-b', 'side');
  const offMain = commit('not on main');
  return { repo, live, candidate, repaired, offMain };
}
// The step's own shell is run here, as it is on the runner.
function take(h, commit, { live = h.live, candidate = h.candidate } = {}) {
  const step = releaseJob().split('- name: Take the tests of the named main commit')[1].split('      - name:')[0];
  const script = step.split('run: |\n')[1].split('\n').map((l) => l.slice(10)).join('\n');
  const root = mkdtempSync(join(tmpdir(), 'taken-'));
  symlinkSync(h.repo, join(root, 'tools'));
  const got = spawnSync('bash', ['-e', '-c', script], { cwd: root, encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: root, TESTS: commit, LIVE: live, CANDIDATE: candidate } });
  return { status: got.status, said: got.stdout + got.stderr, out: join(root, 'tests') };
}

test('the tests and sample data of a named main commit are taken, never app code', () => {
  const h = history();
  for (const commit of [h.candidate, h.repaired]) {
    const { status, said, out } = take(h, commit);
    assert.equal(status, 0, said);
    for (const f of PICKED) assert.equal(readFileSync(join(out, f), 'utf8'), commit === h.repaired ? 'repaired' : 'candidate');
    assert.equal(existsSync(join(out, 'web/app')), false);
  }
});

test('a named tests commit that is short, unknown, off main or older than a version is refused', () => {
  const h = history();
  const refused = [
    [h.repaired.slice(0, 12), {}, /full 40-character sha/],
    ['main', {}, /full 40-character sha/],
    ['c'.repeat(40), {}, /is not on main/],
    [h.offMain, {}, /is not on main/],
    [h.live, {}, new RegExp(`older than ${h.candidate}`)],
    [h.candidate, { live: h.repaired }, new RegExp(`older than ${h.repaired}`)],
    [h.repaired, { live: h.offMain }, new RegExp(`older than ${h.offMain}`)],
  ];
  for (const [commit, versions, why] of refused) {
    const { status, said, out } = take(h, commit, versions);
    assert.equal(status, 1, `${commit}: ${said}`);
    assert.match(said, why);
    assert.equal(existsSync(out), false);
  }
});

test('the named tests commit is written into the list and both lists must name the same one', () => {
  const own = listing(run({ t1: 'passed' }));
  const named = (sha, testsFrom) => buildList({ listing: own, run: report(run({ t1: 'passed' })), sha, testsFrom, ...(testsFrom ? { ownListing: own } : {}) });
  const THIRD = 'd'.repeat(40);
  assert.equal(named(NEW, THIRD).tests_from, THIRD);
  assert.equal('tests_from' in named(NEW, ''), false);
  const both = fetchInto(github({ live: named(OLD, THIRD), cand: named(NEW, THIRD) }), { testsFrom: THIRD });
  both.go();
  assert.equal(JSON.parse(readFileSync(join(both.out, 'candidate.json'), 'utf8')).tests_from, THIRD);
  for (const [live, cand, over] of [
    [named(OLD, THIRD), named(NEW), {}],
    [named(OLD, THIRD), named(NEW, 'e'.repeat(40)), {}],
    [named(OLD), named(NEW), { testsFrom: THIRD }],
    [named(OLD, 'e'.repeat(40)), named(NEW, 'e'.repeat(40)), { testsFrom: THIRD }],
  ]) {
    const { out, go } = fetchInto(github({ live, cand }), over);
    assert.throws(go, /tests from/);
    assert.equal(existsSync(out), false);
  }
});

test('the release browser job takes the named tests before either version is built; without the input it takes none', () => {
  const job = releaseJob();
  assert.match(releaseWorkflow(), /tests_commit:[\s\S]{0,300}default: ''/);
  const taken = job.indexOf('- name: Take the tests of the named main commit');
  assert.ok(taken > 0 && taken < job.indexOf('- name: Checkout the version to test'));
  assert.match(job, /name: Take the tests of the named main commit\n(\s+#.*\n)?\s+if: inputs\.tests_commit != ''/);
  for (const path of ['$data/web/tests/e2e', '$data/scripts/ci/release-e2e/seed.dump', '$data/scripts/tests/refresh-sample-dates.sql']) assert.ok(job.includes(path), path);
  assert.match(job, /data=\.\.\/tools\n\s+if \[ -n "\$TESTS" \]; then/);
  assert.match(job, /named=\(--tests-from "\$TESTS"/);
});

// E-tests-from-empty-ignored: a test of the version that the named commit no longer has is named, never dropped.
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'release-e2e-lists.mjs');
const inFile = (file, titles) => ({
  errors: [],
  suites: [{ title: file, specs: titles.map((title) => ({ title, file, tests: Object.keys(SIZE).map((p) => ({ projectName: p, status: 'expected', annotations: [], results: [{ status: 'passed' }] })) })) }],
});
const both = (...reports) => ({ errors: [], suites: reports.flatMap((r) => r.suites) });
function convert(files, args) {
  const dir = mkdtempSync(join(tmpdir(), 'convert-'));
  for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
  const got = spawnSync('node', [SCRIPT, 'convert', '--listing', 'listing.json', '--run', 'run.json', '--sha', NEW, '--out', 'out.json', ...args], { cwd: dir, encoding: 'utf8' });
  const out = join(dir, 'out.json');
  return { status: got.status, said: got.stdout + got.stderr, list: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null };
}
const NAMED = { 'listing.json': inFile('a.spec.ts', ['kept']), 'run.json': inFile('a.spec.ts', ['kept']) };

test('an empty --tests-from, --own-listing or --renames value is refused', () => {
  for (const args of [['--tests-from', ''], ['--tests-from'], ['--tests-from', '--own-listing', 'own.json'], ['--own-listing', ''], ['--renames', '']]) {
    const got = convert(NAMED, args);
    assert.equal(got.status, 1, `${args}: ${got.said}`);
    assert.match(got.said, /is given without a value/);
    assert.equal(got.list, null);
  }
});

test('a named tests commit without the version\'s own test listing is refused, and so is a broken listing', () => {
  const alone = convert(NAMED, ['--tests-from', OLD]);
  assert.equal(alone.status, 1, alone.said);
  assert.match(alone.said, /--own-listing/);
  const broken = convert({ ...NAMED, 'own.json': { errors: [{ message: 'cannot load' }], suites: [] } }, ['--tests-from', OLD, '--own-listing', 'own.json']);
  assert.equal(broken.status, 1, broken.said);
  assert.match(broken.said, /cannot load/);
});

test('every test of the version that the named commit lacks is in the record and printed, at both sizes', () => {
  const own = both(inFile('a.spec.ts', ['kept', 'removed']), inFile('gone.spec.ts', ['g1']));
  const got = convert({ ...NAMED, 'own.json': own }, ['--tests-from', OLD, '--own-listing', 'own.json']);
  assert.equal(got.status, 0, got.said);
  assert.deepEqual(got.list.not_in_tests_commit, ['desktop', 'phone'].flatMap((size) => [{ size, name: 'a.spec.ts > removed' }, { size, name: 'gone.spec.ts > g1' }]).sort((a, b) => (a.size + a.name).localeCompare(b.size + b.name)));
  assert.match(got.said, /not in the named tests commit.*\n.*a\.spec\.ts > removed/s);
  const none = convert({ ...NAMED, 'own.json': NAMED['listing.json'] }, ['--tests-from', OLD, '--own-listing', 'own.json']);
  assert.deepEqual(none.list.not_in_tests_commit, []);
});

test('a test in a file git says was renamed is named as renamed; one that is not there after the rename is only missing', () => {
  const files = {
    'listing.json': inFile('new.spec.ts', ['t1', 'added']),
    'run.json': inFile('new.spec.ts', ['t1', 'added']),
    'own.json': inFile('old.spec.ts', ['t1', 'dropped']),
    'renames.tsv': 'R087\tweb/tests/e2e/old.spec.ts\tweb/tests/e2e/new.spec.ts\n',
  };
  const got = convert(files, ['--tests-from', OLD, '--own-listing', 'own.json', '--renames', 'renames.tsv']);
  assert.equal(got.status, 0, got.said);
  assert.deepEqual(got.list.not_in_tests_commit.filter((r) => r.size === 'phone'), [
    { size: 'phone', name: 'old.spec.ts > dropped' },
    { size: 'phone', name: 'old.spec.ts > t1', renamed_to: 'new.spec.ts > t1' },
  ]);
});

test('fetch refuses a named-commit list that does not say what it left out, and prints what was left out', () => {
  const own = inFile('a.spec.ts', ['kept', 'removed']);
  const list = (sha, ownListing) => buildList({ listing: NAMED['listing.json'], run: NAMED['run.json'], sha, testsFrom: NEW, ownListing });
  const silent = fetchInto(github({ live: list(OLD), cand: list(NEW) }), { testsFrom: NEW });
  assert.throws(silent.go, /does not say which of the version's tests/);
  const said = [];
  const log = console.log;
  console.log = (line) => said.push(line);
  try {
    fetchInto(github({ live: list(OLD, own), cand: list(NEW, own) }), { testsFrom: NEW }).go();
  } finally {
    console.log = log;
  }
  assert.match(said.join('\n'), /live: 2 test\(s\).*not in the named tests commit/);
  assert.match(said.join('\n'), /candidate: 2 test\(s\)/);
});

// The step's own shell is run, with this script, as on the runner.
function write(tests, sides) {
  const root = mkdtempSync(join(tmpdir(), 'write-'));
  const h = history();
  mkdirSync(join(h.repo, 'scripts/ci'), { recursive: true });
  writeFileSync(join(h.repo, 'scripts/ci/release-e2e-lists.mjs'), readFileSync(SCRIPT));
  // A real directory, not a link: the script runs nothing when reached through a linked path.
  renameSync(h.repo, join(root, 'tools'));
  symlinkSync(join(root, 'tools'), join(root, 'app'));
  for (const [name, value] of Object.entries(sides)) writeFileSync(join(root, name), JSON.stringify(value));
  const step = releaseJob().split('- name: Write the result list')[1].split('      - name:')[0];
  const script = step.split('run: |\n')[1].split('\n').map((l) => l.slice(10)).join('\n');
  const got = spawnSync('bash', ['-e', '-c', script], { cwd: root, encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: root, SIDE: 'candidate', SHA: h.candidate, TESTS: tests ? h.repaired : '' } });
  assert.equal(got.status, 0, got.stdout + got.stderr);
  return JSON.parse(readFileSync(join(root, 'candidate.json'), 'utf8'));
}

test('the workflow step passes no tests commit when there is none, and the own listing when there is one', () => {
  const plain = write(false, NAMED);
  assert.equal('tests_from' in plain || 'not_in_tests_commit' in plain, false);
  const named = write(true, { ...NAMED, 'own-listing.json': inFile('a.spec.ts', ['kept', 'removed']) });
  assert.deepEqual(named.not_in_tests_commit.map((r) => r.name), ['a.spec.ts > removed', 'a.spec.ts > removed']);
  const job = releaseJob();
  const listed = job.indexOf('PLAYWRIGHT_JSON_OUTPUT_NAME="$RUNNER_TEMP/own-listing.json"');
  assert.ok(listed > 0 && listed < job.indexOf('rm -rf web/tests/e2e'), 'the own tests are listed before they are replaced');
});
