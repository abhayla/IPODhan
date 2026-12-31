// Self-test of the review gate (OD-200, row B26): the tier classifier, the body checker and the parity
// between the rule's tier 1 list and the code. Builtins only. Run by pr-gate.yml AND docs-gate.yml (a
// rule-only PR is a .md change), and by review-gate.yml as a sanity check of main's copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { classifyFiles, hunkRanges, safePath, SPEC_FILE, specSectionRange } from '../review-tiers.mjs';
import { checkBody, needsTester, parseBody, READ_ONLY_FILES, writeAdded, RULE_CUTOFF, sameTestedFiles, testerErrors } from '../require-review-lines.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const none = { readBase: async () => null, readHead: async () => null };
const f = (filename, extra = {}) => ({ filename, status: 'modified', ...extra });
const tier = async (files, io = none, opts) => (await classifyFiles(files, io, opts)).tier;
const fixed = (text) => ({ readBase: async () => text, readHead: async () => text });

const SHA = 'abcdef1234567890abcdef1234567890abcdef12';
const body = (...lines) => lines.join('\n');
const T1 = body('Review tier: 1', 'Tracker row: B26', 'Design review: PASS reviews/20261214-D-B26-4 design-sha256 6b492d4e51f3',
  `Diff review: PASS @ ${SHA.slice(0, 9)}`);
const check = (b, computed, extra = {}) => checkBody({ body: b, headSha: SHA, createdAt: '2026-12-15T00:00:00Z', ...extra }, computed);
const C1 = { tier: '1', rank: 2 }; const C2 = { tier: '2', rank: 1 }; const CX = { tier: 'exempt', rank: 0 };

test('tiers: docs, root md and tier 2 or 1 paths', async () => {
  assert.equal(await tier([f('docs/ops/notes.md')]), 'exempt');
  assert.equal(await tier([f('README.md')]), 'exempt');
  assert.equal(await tier([f('CLAUDE.md')]), '2');
  assert.equal(await tier([f('5W-CONTEXT.md')]), '2');
  assert.equal(await tier([f('.claude/rules/x.md')]), '2');
  assert.equal(await tier([f('web/README.md')]), '2');
  assert.equal(await tier([f('web/lib/services/README.md')]), '1');
  assert.equal(await tier([f('docs/ops/x.json')]), '1');
  assert.equal(await tier([f('docs/reviews/detection-checks/a.json')]), '2');
  assert.equal(await tier([f('web/components/Foo.tsx')]), '2');
  assert.equal(await tier([f('scraper/src/a.ts'), f('docs/a.md')]), '1');
  assert.equal(await tier([f('docs/a.md'), f('web/components/Foo.tsx')]), '2');
});

test('tiers: renames count both sides, tests keep tree tier unless a test file', async () => {
  assert.equal(await tier([{ filename: 'web/components/a.ts', previous_filename: 'scraper/src/a.ts', status: 'renamed' }]), '1');
  assert.equal(await tier([f('scraper/src/a.test.ts')]), '2');
  assert.equal(await tier([f('scraper/src/tests/helper.ts')]), '1');
  assert.equal(await tier([f('scripts/ci/review-tiers.mjs')]), '1');
  assert.equal(await tier([f('scripts/ci/tests/require-review-lines.test.mjs')]), '1');
  assert.equal(await tier([f('scripts/ci/require-review-lines.mjs')]), '1');
  assert.equal(await tier([f('scripts/ci/tests/other.test.mjs')]), '2');
});

test('tiers: workflows are exact names, named tier 1 wins, unknown is tier 1', async () => {
  assert.equal(await tier([f('.github/workflows/schema-readings.yml')]), '1');
  assert.equal(await tier([f('.github/workflows/review-gate.yml')]), '1');
  assert.equal(await tier([f('.github/workflows/db-connection-readings.yml')]), '2');
  assert.equal(await tier([f('.github/workflows/pr-gate.yml')]), '2');
  assert.equal(await tier([f('.github/workflows/docs-gate.yml')]), '2');
  assert.equal(await tier([f('.github/workflows/something-new.yml')]), '1');
  assert.equal(await tier([f('.github/workflows/repair-foo.yml')]), '1');
});

test('tiers: api routes are judged by content at base and head', async () => {
  const route = 'web/app/api/ipos/route.ts';
  assert.equal(await tier([f(route)], fixed('export async function GET() {}')), '2');
  assert.equal(await tier([f(route)], fixed('export async function POST() {}')), '1');
  assert.equal(await tier([f(route)], fixed('export const DELETE = async () => {}')), '1');
  assert.equal(await tier([f(route)], fixed('const POST = 1; export { POST }')), '1');
  assert.equal(await tier([f(route)], fixed('export * from "./x"')), '1');
  assert.equal(await tier([f('web/app/api/admin/x/route.ts')], fixed('export async function GET() {}')), '1');
  const removed = { filename: route, status: 'removed' };
  assert.equal(await tier([removed], { readBase: async () => 'export async function POST() {}', readHead: async () => null }), '1');
  assert.equal(await tier([f(route)], { readBase: async () => 'export async function POST() {}', readHead: async () => 'export async function GET() {}' }), '1');
  assert.equal(await tier([f(route)], { readBase: async () => { throw new Error('boom'); }, readHead: async () => '' }), '1');
  assert.equal(await tier([f(route)], none), '1');
});

const specText = ['# t', '## 0.0 a', 'row', '## 1. one', 'x', '## 2. two', 'a', 'b', '## 7. seven', 'c', 'd', '## 8. eight', 'e'].join('\n');
const spec = (patch, status = 'modified') => ({ filename: SPEC_FILE, status, patch });

test('tiers: spec file is tier 1 only for sections 2-7, SPEC CHANGE, or an unreadable diff', async () => {
  assert.deepEqual(specSectionRange(specText), { start: 6, end: 11 });
  assert.equal(specSectionRange(specText.replace('## 8. eight', 'x')), null);
  assert.deepEqual(hunkRanges('@@ -3,2 +3,4 @@ x'), [{ oldStart: 3, oldEnd: 4, newStart: 3, newEnd: 6 }]);
  assert.equal(await tier([spec('@@ -2,1 +2,2 @@\n+new row')], fixed(specText)), '2');
  assert.equal(await tier([spec('@@ -5,1 +5,2 @@\n+a rule')], fixed(specText)), '1');
  assert.equal(await tier([spec('@@ -7,2 +7,0 @@\n-gone\n-gone')], fixed(specText)), '1');
  assert.equal(await tier([spec('@@ -1,1 +1,1 @@\n+| OD-9 | SPEC CHANGE |')], fixed(specText)), '1');
  assert.equal(await tier([{ filename: SPEC_FILE, status: 'modified' }], fixed(specText)), '1');
  assert.equal(await tier([spec('@@ -2,1 +2,1 @@\n+x')], none), '1');
  assert.equal(await tier([spec('@@ -2,1 +2,1 @@\n+x')], fixed(specText.replace('## 2. two', 'two'))), '1');
  const shifted = { readBase: async () => specText, readHead: async () => `${'+\n'.repeat(3)}${specText}` };
  assert.equal(await tier([spec('@@ -11,1 +14,1 @@\n+x')], shifted), '1');
});

test('tiers: a short file list and unsafe names', async () => {
  const r = await classifyFiles([f('docs/a.md')], none, { changedFiles: 3001 });
  assert.equal(r.tier, '1');
  assert.ok(r.notes.length > 0);
  assert.equal(safePath('::error::x\r\nrm $(x) #y'), 'error::xrm $(x) #y');
  assert.equal(await tier([f('docs/a b#$(x).md')]), 'exempt');
});

test('body: lines, grammar and conflicts', () => {
  assert.equal(check(T1, C1).ok, true);
  assert.equal(check(T1.replace(/\n/g, '\r\n'), C1).ok, true);
  assert.equal(check(T1.replace('Review tier: 1', 'Review tier: 1 (touches scraper/src)'), C1).ok, true);
  assert.equal(check(T1.replace('Review tier: 1', 'review tier: 1').toUpperCase().replace('B26', 'B26'), C1).ok, true);
  assert.equal(check('Our Review tier: 1 here\nTracker row: B26', C1).ok, false);
  assert.equal(check(`<!--\n${T1}\n-->`, C1).ok, false);
  assert.equal(check(`\`\`\`\n${T1}\n\`\`\``, C1).ok, false);
  assert.equal(check(`<!-- open\n${T1}`, C1).ok, false);
  assert.equal(check(`\`\`\`\n${T1}`, C1).ok, false);
  assert.equal(check(`${T1}\nReview tier: 2`, C1).ok, false);
  assert.equal(check(`${T1}\nReview tier: 1`, C1).ok, true);
  assert.ok(parseBody(T1).lines['diff review'].sha);
});

test('body: declared versus computed tier', () => {
  assert.equal(check('Review tier: exempt', CX).ok, true);
  assert.equal(check('Review tier: exempt', C2).ok, false);
  assert.equal(check('Review tier: 2', C1).ok, false);
  assert.equal(check('Review tier: 2\nTracker row: B1\nDiff review: PASS @ abcdef1', C2).ok, true);
  assert.equal(check('Review tier: 1\nTracker row: B1\nDiff review: PASS @ abcdef1', C2).ok, true);
  assert.equal(check('', C2).ok, false);
});

test('classify: scriptOnly only for test files and scripts', async () => {
  const io = { readBase: async () => null, readHead: async () => null };
  const f = (...n) => n.map((filename) => ({ filename, status: 'modified' }));
  assert.equal((await classifyFiles(f('scripts/ops/x.mjs', 'web/tests/unit/a.test.ts'), io)).scriptOnly, true);
  assert.equal((await classifyFiles(f('web/app/page.tsx'), io)).scriptOnly, false);
  for (const p of ['scripts/ci/review-tiers.mjs', 'scripts/ci/require-review-lines.mjs', 'scripts/ci/review-mechanical.mjs',
    'scripts/ci/require-detection-change.mjs', 'scripts/ci/check-security-boundary-wired.mjs',
    'scripts/ci/local-gate-shell-allowlist.mjs']) {
    const r = await classifyFiles(f(p), io);
    assert.equal(r.tier, '1', p);
    assert.equal(r.scriptOnly, false, p);
  }
  for (const p of ['scripts/check-staged-secrets.js', 'scripts/lib/no-public-gmp.mjs', 'scripts/ci/require-db-writer-guard.mjs',
    'scripts/ops/merge-if-current.mjs', 'scripts/ops/run-deploy-x.mjs', 'scripts/db/write-lock/a.mjs']) {
    assert.equal((await classifyFiles(f(p), io)).scriptOnly, false, p);
  }
  assert.equal((await classifyFiles(f('scraper/src/a.ts', 'a.test.ts'), io)).scriptOnly, false);
});

test('body: script-only PRs accept a SCRIPT line, others do not', () => {
  const S = { ...C2, scriptOnly: true };
  assert.equal(check('Review tier: 2\nTracker row: B1\nReview: SCRIPT @ abcdef1', S).ok, true);
  assert.equal(check('Review tier: 2\nTracker row: B1\nReview: SCRIPT @ abcdef1', C2).ok, false);
  assert.equal(check('Review tier: 2\nTracker row: B1\nReview: SCRIPT @ abcdef1', C1).ok, false);
});

test('body: design, diff and row lines', () => {
  assert.equal(check(T1.replace('D-B26-4', 'D-B24-1'), C1).ok, false);
  assert.equal(check(T1.replace('design-sha256 6b492d4e51f3', ''), C1).ok, false);
  // One review (rule v2): 'Review: PASS @ sha' replaces the diff and design lines; the design line is optional.
  const ONE = body('Review tier: 1', 'Tracker row: B26', `Review: PASS @ ${SHA.slice(0, 9)}`);
  assert.equal(check(ONE, C1).ok, true);
  assert.equal(check(ONE.replace('abcdef123', 'abcdef999'), C1).ok, false);
  assert.equal(check(ONE.replace(/Review: PASS.*/, ''), C1).ok, false);
  assert.equal(check(`${ONE}\nDiff review: PASS @ abcdef999`, C1).ok, false);
  assert.equal(check(`${ONE}\nDesign review: PASS reviews/20261216-D-B24-1 design-sha256 6b492d4e51f3`, C1).ok, false);
  assert.equal(check(T1.replace('abcdef123', 'abcdef999'), C1).ok, false);
  assert.equal(check(T1.replace('abcdef123', 'ABCDEF123'), C1).ok, true);
  assert.equal(check(T1.replace('Tracker row: B26\n', ''), C1).ok, false);
  assert.equal(check(T1.replace(/Design review.*\n/, ''), C2).ok, true);
  assert.equal(check(T1.replace(/Design review.*\n/, ''), C1).ok, true);
});

test('body: HOTFIX line needs 20+ characters and still needs the review line', () => {
  const noDesign = T1.replace(/Design review.*\n/, '');
  const hot = check(`${noDesign}\nHOTFIX: staging loses rows every cycle, Claude`, C1);
  assert.equal(hot.ok, true);
  assert.equal(hot.warnings.length, 1);
  assert.equal(check(`${noDesign}\nHOTFIX: urgent`, C1).ok, false);
  assert.equal(check(`Review tier: 1\nTracker row: B1\nHOTFIX: staging loses rows every cycle, Claude`, C1).ok, false);
});

test('body: a PR older than the rule passes with a note', () => {
  const r = check('', C1, { createdAt: '2026-12-14T03:32:00Z' });
  assert.equal(r.ok, true);
  assert.ok(r.notes.length > 0);
  assert.ok(Date.parse(RULE_CUTOFF) > 0);
});

// Parity: every backticked pattern in the rule's tier 1 paragraph must classify as tier 1 in the code.
test('parity: the rule tier 1 list and the code agree', async () => {
  const rule = readFileSync(path.join(root, '.claude/rules/independent-review.md'), 'utf8');
  const start = rule.indexOf('**Tier 1');
  const end = rule.indexOf('Test\nfiles', start) >= 0 ? rule.indexOf('Test\nfiles', start) : rule.indexOf('Test files', start);
  assert.ok(start >= 0 && end > start, 'tier 1 paragraph not found in the rule');
  const patterns = [...rule.slice(start, end).matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((p) => !/^(Tier|D|P)\b/.test(p));
  assert.ok(patterns.length >= 30, `only ${patterns.length} patterns found in the rule slice`);
  for (const p of patterns) {
    let sample; let io = none;
    if (p === 'web/app/api/**') {
      sample = 'web/app/api/x/route.ts';
      io = fixed('export async function POST() {}');
    } else if (/^[a-z0-9*-]+$/.test(p)) {
      sample = `.github/workflows/${p.replace(/\*/g, 'x')}.yml`;
    } else {
      sample = p.replace(/\*\*/g, 'x/y.ts').replace(/\*/g, 'x');
    }
    assert.equal(await tier([f(sample)], io), '1', `rule pattern ${p} (sample ${sample}) is not tier 1 in review-tiers.mjs`);
  }
});

// The steps that run this file must stay in both CI workflows (a tier 2 edit could delete them).
test('wiring: pr-gate.yml and docs-gate.yml run this test', () => {
  for (const wf of ['pr-gate.yml', 'docs-gate.yml']) {
    const text = readFileSync(path.join(root, '.github/workflows', wf), 'utf8');
    assert.match(text, /run:\s*node --test scripts\/ci\/tests\/require-review-lines\.test\.mjs/, `${wf} lost the review gate step`);
  }
});

test('body: tracker row ids with a prefix or a long name pass, placeholders fail', () => {
  const mk = (id) => T1.replace('Tracker row: B26', 'Tracker row: ' + id).replace('D-B26-4', 'D-' + id + '-4');
  for (const id of ['A1', 'B4b', 'E1667', 'E49203041356', 'E-A36c', 'E-final-review-input', 'B27', 'A46-W6', 'A25b']) assert.equal(check(mk(id), C1).ok, true, id);
  for (const id of ['TBD', 'TBA', 'WIP', 'todo', 'none', 'pending', 'NA', 'row', '1684', 'PR-1684', 'issues/B29', 'NULL']) {
    const r = check(mk(id), C1);
    assert.equal(r.ok, false, id);
    assert.match(JSON.stringify(r), /Tracker row/, id + ' must fail on the Tracker row line, not on a row/design mismatch');
  }
});

test('wiring: review-gate.yml uses pull_request, checks out main only, no pull_request_target trigger anywhere', async () => {
  const fs = await import('node:fs');
  const gate = fs.readFileSync(path.join(root, '.github/workflows/review-gate.yml'), 'utf8');
  const code = gate.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.match(code, /^on:\s*\n\s+pull_request:/m);
  assert.match(code, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.match(code, /node scripts\/ci\/require-review-lines\.mjs/);
  assert.ok(!/^\s+if:.*draft/m.test(code), 'a job-level draft skip counts as a pass for a required check (row B24)');
  const checker = fs.readFileSync(path.join(root, 'scripts/ci/require-review-lines.mjs'), 'utf8');
  assert.match(checker, /if \(pr\.draft\) \{[^}]*process\.exit\(1\)/);
  for (const f of fs.readdirSync(path.join(root, '.github/workflows')).filter((n) => /\.ya?ml$/.test(n))) {
    const body = fs.readFileSync(path.join(root, '.github/workflows', f), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    assert.ok(!/^\s*pull_request_target\s*:/m.test(body) && !/\[[^\]]*pull_request_target/.test(body), f + ' has a pull_request_target trigger');
    assert.ok(!/^zz-gate-probe/.test(f), f + ' is a leftover probe');
  }
});

test('paperwork is asked at merge only of PRs opened from 28 Dec', () => {
  const C = { tier: '1', rank: 2, scriptOnly: false };
  const at = (createdAt, b) => check(b, C, { createdAt, title: 'fix(scraper): x', filenames: ['scraper/src/a.ts'] }).errors.join('; ');
  const bare = `Tester: PASS @ ${SHA.slice(0, 12)}\nReview tier: 1\nTracker row: B26\nReview: PASS @ ${SHA.slice(0, 12)}\nLive values: PASS @ ${SHA.slice(0, 12)}`;
  assert.equal(at('2026-12-27T10:00:00Z', bare), '');
  assert.match(at('2026-12-28T10:00:00Z', bare), /Self-check.*Fix kind/);
  assert.equal(at('2026-12-28T10:00:00Z', `${bare}\nFix kind: BOTH\nSpec case: none - gate only\nSelf-check: n/a: gate only`), '');
});

// W13-01 (requirement 13.7, D179): the required check asks for the live values result, not only reads its format.
const LV = body('Review tier: 1', 'Tracker row: W13-01', `Review: PASS @ ${SHA.slice(0, 9)}`, `Tester: PASS @ ${SHA.slice(0, 9)}`);
const READ = { filenames: ['scraper/src/services/save-step.ts'] };
const lv = (extraLines, extra = READ) => check(body(LV, ...extraLines), C1, extra);

test('live values: a read or save change is refused without a result for this head', () => {
  for (const filenames of [['scraper/src/services/save-step.ts'], ['scraper/scripts/persist-filing.ts'],
    ['scraper/scripts/reader/table.py'], ['packages/shared/src/write-path/gate.ts']]) {
    const r = lv([], { filenames });
    assert.equal(r.ok, false, filenames[0]);
    assert.match(r.errors.join(' '), /live-value-check/);
  }
  assert.match(lv(['Live values: PASS @ abcdef999999']).errors.join(' '), /not the head/);
  assert.equal(lv(['Live values: PARTIAL-PASS @ abcdef1']).ok, false);
  assert.equal(lv(['Live values: CANNOT-JUDGE @ abcdef1']).ok, false);
  assert.equal(lv([`Live values: PASS @ ${SHA.slice(0, 12)}`]).ok, true);
});

test('live values: a waiver must name every value', () => {
  const at = SHA.slice(0, 12);
  const head = [`Live values: WAIVED @ ${at} - 2 values, the reader now takes the newer figure coordinator (owner) 10:30 IST`,
    `Live values run: @ ${at} 2 values need a waiver; IPOs not judged: none`];
  const one = (name) => `Live value waived @ ${at}: ${name} :: the offer document prints the new figure, page 12 coordinator (owner) 10:31 IST`;
  assert.equal(lv([...head, one('alpha lot size 100 -> 120'), one('beta lot size 10 -> 12')]).ok, true);
  assert.equal(lv([...head, one('alpha lot size 100 -> 120')]).ok, false);
  assert.equal(lv([head[0], one('alpha lot size 100 -> 120'), one('beta lot size 10 -> 12')]).ok, false);
});

// Row E-live-check-waiver-hides-unjudged (requirement 13.7): a waiver for 0 values let a change merge without
// naming the IPOs the run could not judge.
test('live values: a waiver names every IPO the run did not judge, with its reason', () => {
  const at = SHA.slice(0, 12);
  const waived = `Live values: WAIVED @ ${at} - 0 values, the run could not judge two IPOs coordinator (owner) 10:30 IST`;
  const run = `Live values run: @ ${at} 0 values need a waiver; IPOs not judged: alpha-ipo, beta-ipo`;
  const ipo = (slug, sha = at, why = 'its advert is a scan the reader cannot open here') =>
    `Live IPO not judged @ ${sha}: ${slug} :: ${why} coordinator (owner) 10:31 IST`;
  assert.equal(lv([waived, `Live values run: @ ${at} 0 values need a waiver`]).ok, false, 'a run line that does not say what was judged');
  assert.equal(lv([waived, run]).ok, false, 'no IPO named');
  assert.match(lv([waived, run]).errors.join(' '), /alpha-ipo, beta-ipo/);
  assert.equal(lv([waived, run, ipo('alpha-ipo'), ipo('beta-ipo')]).ok, true);
  const one = lv([waived, run, ipo('alpha-ipo'), ipo('alpha-ipo')]);
  assert.equal(one.ok, false);
  assert.match(one.errors.join(' '), /beta-ipo/);
  assert.equal(lv([waived, run, ipo('alpha-ipo'), ipo('beta-ipo', '1111111')]).ok, false, 'a line for another head');
  assert.equal(lv([waived, run, ipo('alpha-ipo'), ipo('beta-ipo', at, 'short')]).ok, false, 'no reason');
  assert.equal(lv([waived, run, ipo('alpha-ipo'), ipo('beta-ipo', at, '<why this IPO was not judged, from the NOT JUDGED line>')]).ok, false, 'the placeholder');
  // A second run line on the same head cannot drop an IPO the first one named.
  assert.equal(lv([waived, run, `Live values run: @ ${at} 0 values need a waiver; IPOs not judged: none`]).ok, false);
});

test('live values: every run line for the head must read in full, and PASS must agree with it', () => {
  const at = SHA.slice(0, 12);
  const waived = `Live values: WAIVED @ ${at} - 0 values, the run could not judge two IPOs coordinator (owner) 10:30 IST`;
  const run = (tail) => `Live values run: @ ${at} 0 values need a waiver${tail}`;
  const why = `Live IPO not judged @ ${at}: alpha :: its advert is a scan the reader cannot open coordinator (owner) 10:31 IST`;
  const none = run('; IPOs not judged: none');
  for (const [name, lines] of [
    ['trailing text then none', [run('; IPOs not judged: alpha, beta; note'), none]],
    ['old format then none', [run(''), none]],
    ['wrapped list', [run('; IPOs not judged: alpha,'), 'beta', why]],
    ['only a comma', [run('; IPOs not judged: ,')]],
    ['unreadable sha then none', ['Live values run: the head 0 values need a waiver', none]],
  ]) assert.equal(lv([waived, ...lines]).ok, false, name);
  assert.equal(lv([waived, run('; IPOs not judged: alpha; cannot judge'), why]).ok, true);
  const pass = `Live values: PASS @ ${at}`;
  assert.equal(lv([pass, run('; IPOs not judged: no-document-ipo')]).ok, true, 'a PASS may list an IPO with no document');
  assert.equal(lv([pass, `Live values run: @ ${at} 2 values need a waiver; IPOs not judged: none`]).ok, false);
  assert.equal(lv([pass, run('; IPOs not judged: alpha; cannot judge')]).ok, false);
  assert.equal(lv([pass, run('; IPOs not judged: none; try-out only')]).ok, false);
});

test('live values: a try-out run (--slugs or --base) cannot be waived', () => {
  const at = SHA.slice(0, 12);
  const r = lv([`Live values: WAIVED @ ${at} - 0 values, tried out on one IPO only coordinator (owner) 10:30 IST`,
    `Live values run: @ ${at} 0 values need a waiver; IPOs not judged: none; try-out only`]);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /try-out/);
});

test('live values: a PR opened before the review rule cannot carry two conflicting result lines', () => {
  const old = { ...READ, createdAt: '2026-12-13T00:00:00Z' };
  const r = check(body(`Live values: PASS @ ${SHA.slice(0, 12)}`, 'Live values: CANNOT-JUDGE @ abcdef1'), C1, old);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /conflicting 'live values'/);
});

test('live values: test-only, docs, web and group PRs are not stopped; a file moved out of the read path is', () => {
  assert.equal(lv([], { filenames: ['scraper/src/services/save-step.test.ts', 'scraper/scripts/test_reader.py'] }).ok, true);
  assert.equal(lv([], { filenames: ['docs/ops/notes.md'] }).ok, true);
  assert.equal(lv([], { filenames: ['web/app/page.tsx', 'scripts/ci/review-mechanical.mjs'] }).ok, true);
  assert.equal(lv(['Group members: #1, #2, #3'], { filenames: ['web/app/page.tsx'] }).ok, true);
  assert.equal(lv(['Group members: #1, #2, #3', `Live values: PASS @ ${SHA.slice(0, 12)}`]).ok, true);
  assert.equal(lv(['Group members: #1, #2, #3']).ok, false);
  assert.equal(lv([], { filenames: ['web/lib/moved.ts'], previousFilenames: ['scraper/src/moved.ts'] }).ok, false);
});

test('body: backlog ids W<workflow>-<number> are read; unknown or badly written ones are refused', () => {
  const mk = (id) => T1.replace('Tracker row: B26', `Tracker row: ${id}`).replace('D-B26-4', `D-${id}-4`);
  for (const id of ['W5-01', 'W2A-07', 'W2B-01', 'W13-01', 'W14-12', 'W1-21', 'W9-100']) {
    assert.equal(check(mk(id), C1).ok, true, id);
    assert.equal(parseBody(mk(id)).lines['tracker row'].row, id);
  }
  assert.equal(parseBody('Tracker row: w13-01').lines['tracker row'].row, 'W13-01');
  for (const id of ['W0-01', 'W15-01', 'W2-01', 'W2C-01', 'W13A-01', 'W13-1', 'W13-0001', 'W13-01x', 'W13', 'W-01', 'W13_01', 'X13-01']) {
    const r = check(mk(id), C1);
    assert.equal(r.ok, false, id);
    assert.match(JSON.stringify(r), /Tracker row/, id);
  }
  assert.equal(check('Review tier: 1\nTracker row: W13-01', C1).ok, false, 'a review record is still required');
});

test('live values: a PR opened before the review rule is exempt from the review lines, not from the live values result', () => {
  const old = { ...READ, createdAt: '2026-12-13T00:00:00Z' };
  const without = check('', C1, old);
  assert.equal(without.ok, false);
  assert.match(without.errors.join(' '), /live-value-check/);
  assert.equal(check(`Live values: PASS @ ${SHA.slice(0, 12)}\nTester: PASS @ ${SHA.slice(0, 12)}`, C1, old).ok, true);
});

// Row E-reader-merge-order (D180): a document reader change goes live in its own release, and releases are cut from
// main, so it must not merge without naming that release. PR 2341 merged on 30 Dec 2026 ahead of PR 2436 and had to
// be taken back out of main. Both file lists below are the real ones.
const PR_2341 = [
  'docs/design/comparison-family-decisions.mjs',
  'docs/design/data-sourcing-pull-model.md',
  'docs/design/field-source-resolution.spec.mjs',
  'packages/shared/src/db/schema.ts',
  'packages/shared/src/repositories/ipo-valuation-repository.ts',
  'packages/shared/src/write-path/new-field-registry.test.ts',
  'scraper/config/document-only-columns.json',
  'scraper/config/field-manifest.json',
  'scraper/config/manifest-rank-coverage-gaps.baseline.json',
  'scraper/scripts/advert_market_cap.py',
  'scraper/scripts/extract_filing.py',
  'scraper/scripts/kpi_table.py',
  'scraper/scripts/post_issue_holding.py',
  'scraper/scripts/test_advert_holding.py',
  'scraper/scripts/test_advert_market_cap_ocr.py',
  'scraper/scripts/test_kpi_wrapped_borrowings.py',
  'scraper/src/services/cross-document-agreement.ts',
  'scraper/src/services/document-only-fields.ts',
  'scraper/src/services/document-refusals.ts',
  'scraper/src/services/filing-persister.ts',
  'scraper/src/services/holding-stale-clear.ts',
  'scraper/src/services/ocr-value-mark.ts',
  'scraper/src/services/step-ledger-recorders.ts',
  'scraper/tests/unit/config/field-manifest-comparison-family.test.ts',
  'scraper/tests/unit/config/field-name-case.test.ts',
  'scraper/tests/unit/pipeline-stages/fixtures/stage-0/expected-schema.json',
  'scraper/tests/unit/scripts/extract-filing.test.ts',
  'scraper/tests/unit/services/cross-document-agreement.test.ts',
  'scraper/tests/unit/services/filing-persister-advert-holding.test.ts',
  'scripts/ops/build-plan-board.mjs',
  'web/drizzle/migrations/20261230064746_military_terrax.sql',
  'web/drizzle/migrations/meta/20261230064746_snapshot.json',
  'web/drizzle/migrations/meta/_journal.json',
  'web/lib/services/provenance-field-groups.ts',
];
const PR_2436 = [
  '.github/workflows/pr-gate.yml',
  'packages/shared/src/services/exchange-override.ts',
  'packages/shared/src/write-path/new-field-writers.test.ts',
  'scraper/src/index.ts',
  'scraper/src/scheduler/listing-day-quote-wake.ts',
  'scraper/src/scrapers/listing-day-price-step.ts',
  'scraper/src/scrapers/listing-day-quote.ts',
  'scraper/src/scrapers/listing-performance-updater.ts',
  'scraper/src/services/admin-alerts.ts',
  'scraper/src/services/job-failure-alerts.ts',
  'scraper/src/services/listing-day-price-store.ts',
  'scraper/src/services/listing-day-price.ts',
  'scraper/src/services/listing-price-unconfirmed.ts',
  'scraper/tests/integration/listing-day-quote.integration.test.ts',
  'scraper/tests/integration/listing-price-admin-hold.integration.test.ts',
  'scraper/tests/unit/scrapers/listing-day-quote.test.ts',
  'scraper/tests/unit/services/listing-day-first-day-proof.test.ts',
  'scraper/tests/unit/services/listing-price-unconfirmed.test.ts',
  'scripts/deploy-linux.sh',
  'scripts/scraper-wake.sh',
  'scripts/tests/scraper-wake.test.sh',
];
const replay = (filenames, extraLines = [], createdAt = '2026-12-26T07:02:43Z') => check(
  body('Review tier: 1', 'Tracker row: E-advert-holding-shares-borrowings', 'Fix kind: LIVE-PATH',
    `Review: PASS @ ${SHA.slice(0, 12)}`, `Live values: PASS @ ${SHA.slice(0, 12)}`, 'Spec case: none - replay',
    'Self-check: replay', `Tester: PASS @ ${SHA.slice(0, 12)}`, ...extraLines), C1, { createdAt, filenames });
const readerRefusal = (r) => r.errors.filter((e) => /Reader release:/.test(e));

test('reader release: PR 2341 as it was merged is refused, and the refusal says what to write', () => {
  const r = replay(PR_2341);
  assert.equal(r.ok, false);
  assert.equal(r.errors.length, 1, r.errors.join('; '));
  assert.match(r.errors[0], /scraper\/scripts\/extract_filing\.py/);
  assert.match(r.errors[0], /'Reader release: <tracker row of that release>'/);
});

test('reader release: PR 2436 as it was merged passes', () => {
  const r = replay(PR_2436, [], '2026-12-29T12:01:12Z');
  assert.equal(r.ok, true, r.errors.join('; '));
});

test('reader release: the line naming the release row lets a reader change through', () => {
  assert.equal(replay(PR_2341, ['Reader release: E-release-2']).ok, true);
  for (const v of ['TBD', 'none', 'later', '']) {
    assert.equal(readerRefusal(replay(PR_2341, [`Reader release: ${v}`])).length, 1, `'${v}' is not a release row`);
  }
  assert.equal(replay(PR_2341, ['Reader release: E-release-2', 'Reader release: E-release-3']).ok, false);
  assert.equal(readerRefusal(replay(PR_2341, ['<!-- Reader release: E-release-2 -->'])).length, 1);
});

test('reader release: every kind of reader file asks, also when renamed away and on an old PR', () => {
  for (const p of ['scraper/scripts/extract_filing.py', 'scraper/scripts/requirements.txt', 'scraper/src/services/extractor-version-floors.ts']) {
    assert.equal(readerRefusal(replay([p])).length, 1, p);
  }
  assert.equal(readerRefusal(check('x', C1, { filenames: ['docs/a.md'], previousFilenames: ['scraper/scripts/a.py'] })).length, 1);
  assert.equal(readerRefusal(replay(['scraper/scripts/a.py'], [], '2026-12-01T00:00:00Z')).length, 1);
});

test('reader release: a reader test file, documentation and a web change are not asked', () => {
  for (const p of ['scraper/scripts/test_advert_holding.py', 'scraper/tests/unit/scripts/extract-filing.test.ts',
    'docs/design/data-sourcing-pull-model.md', 'web/lib/services/provenance-field-groups.ts']) {
    assert.deepEqual(readerRefusal(replay([p])), [], p);
  }
});

const tested = (body, filenames, extra = {}) => testerErrors({ body, filenames, headSha: SHA, ...extra });

test('tester: a data or web page change is refused without a pass for this head, and with an old one', () => {
  for (const file of ['scraper/src/a.ts', 'packages/shared/src/db/schema.ts', 'web/app/ipo/page.tsx', 'web/components/Foo.tsx',
    'web/app/globals.css', 'web/drizzle/migrations/1.sql', 'scraper/scripts/persist-filing.ts', 'scripts/fix-lot-size.ts', 'web/package.json']) {
    assert.match(tested('', [file])[0], /Tester: PASS @ abcdef123456/, file);
    assert.match(tested('Tester: PASS @ 1234567', [file])[0], /not for this version/, file);
    assert.deepEqual(tested(`Tester: PASS @ ${SHA.slice(0, 12)}`, [file]), [], file);
  }
});

test('tester: test-only, script-only and docs-only changes are not asked', () => {
  const files = ['scraper/tests/unit/a.test.ts', 'web/tests/e2e/a.spec.ts', 'scraper/src/a.test.ts', 'scraper/scripts/test_reader.py',
    'scraper/tests/fixtures/a.json', 'web/lib/services/README.md', 'docs/ops/a.md', 'scripts/ci/require-repair-tool-module.mjs',
    'scripts/ops/reading.mjs', 'scripts/deploy-linux.sh', '.github/workflows/pr-gate.yml', 'package-lock.json',
    'web/scripts/check-sme-count.ts', '.github/workflows/floor-reading.yml'];
  assert.deepEqual(files.filter((f) => needsTester(f)), []);
  assert.deepEqual(tested('', files), []);
});

test('tester: a failed version is refused, and the live values "Tester ran" line is not a pass', () => {
  const files = ['scraper/src/a.ts'];
  assert.match(tested(`Tester: FAIL @ ${SHA.slice(0, 9)}\nTester: PASS @ ${SHA.slice(0, 9)}`, files)[0], /tester failed/);
  assert.deepEqual(tested(`Tester: FAIL @ 1234567\nTester: PASS @ ${SHA.slice(0, 9)}`, files), []);
  assert.equal(tested(`Tester ran @ ${SHA}: scraper/src/a.ts :: ran the night job on a local copy, rows right`, files).length, 1);
  assert.equal(tested(`<!-- Tester: PASS @ ${SHA} -->`, files).length, 1);
});

test('tester: an older tested commit stands only while the asked files are unchanged', () => {
  const file = (filename, sha) => ({ filename, sha, status: 'modified' });
  const head = [file('scraper/src/a.ts', 'aaa'), file('scraper/tests/unit/a.test.ts', 'new')];
  assert.equal(sameTestedFiles(head, [file('scraper/src/a.ts', 'aaa')]), true);
  assert.equal(sameTestedFiles(head, [file('scraper/src/a.ts', 'bbb')]), false);
  assert.equal(sameTestedFiles(head, [file('scraper/src/a.ts', 'aaa'), file('web/app/page.tsx', 'ccc')]), false);
  assert.equal(sameTestedFiles(head, []), false);
  assert.deepEqual(tested('Tester: PASS @ 1234567', ['scraper/src/a.ts'], { held: ['1234567'] }), []);
});

test('tester: the merge check itself refuses, on new and old PRs', () => {
  const pr = { filenames: ['web/components/Foo.tsx'] };
  const b = body('Review tier: 2', 'Tracker row: B26', `Review: PASS @ ${SHA.slice(0, 9)}`);
  assert.match(check(b, C2, pr).errors.join(), /Tester: PASS/);
  assert.equal(check(body(b, `Tester: PASS @ ${SHA.slice(0, 9)}`), C2, pr).ok, true);
  assert.equal(check(b, C2, { ...pr, createdAt: '2026-12-01T00:00:00Z' }).ok, false);
});

// Row E-tester-line-missed-paths (requirement 13.10): web/scripts, scraper-wake.sh and workflows that write data.
const PASS = `Tester: PASS @ ${SHA.slice(0, 12)}`;
const PLANTED = [
  'scripts/scraper-wake.sh', 'web/scripts/fix-outdated-statuses.ts', 'web/scripts/fix-lot-size-defaults.sql',
  'web/scripts/clear-listings-cache.ts', 'web/scripts/seed.js', 'web/scripts/lib/prod-write-guard.ts',
  '.github/workflows/correct-field.yml', '.github/workflows/repair-lone-leg.yml', '.github/workflows/deploy-linux.yml',
  '.github/workflows/scraper-run-now.yml', '.github/workflows/staging-auto.yml', '.github/workflows/staging-test-fault.yml',
  '.github/workflows/reread-one-ipo.yml', '.github/workflows/sync-rank-rules-from-prod.yml',
  // A new file cannot be judged, so it asks.
  'web/scripts/a-new-script.ts', '.github/workflows/a-new-workflow.yml',
];

test('tester: a change to a data-writing script or workflow is refused without a pass for this head', () => {
  for (const file of PLANTED) {
    assert.match(tested('', [file])[0] ?? '', /Tester: PASS @ abcdef123456/, file);
    assert.match(tested('Tester: PASS @ 1234567', [file])[0] ?? '', /not for this version/, file);
    assert.deepEqual(tested(PASS, [file]), [], file);
  }
});

test('tester: a read-only workflow or script, docs and a lockfile-only change pass with no line', () => {
  for (const file of ['.github/workflows/floor-reading.yml', 'web/scripts/check-sme-count.ts', 'web/scripts/README-SEEDING.md',
    '.github/workflows/README.md', 'docs/ops/a.md', 'package-lock.json']) {
    assert.deepEqual(tested('', [file]), [], file);
  }
});

test('tester: every file on the read-only list is there, and none of them writes to a database', () => {
  for (const p of READ_ONLY_FILES) {
    const text = readFileSync(path.join(root, p), 'utf8');
    assert.ok(!/\.(insert|upsert)\(|\b(INSERT INTO|DELETE FROM|TRUNCATE TABLE)\b.*[`'"]|\s--apply --expect-db\b/.test(
      text.split('\n').filter((l) => !/^\s*(#|--|\/\/|\*)/.test(l)).join('\n')), p);
  }
});

test('tester: a read-only file that gains a write, or has no readable diff, is asked', () => {
  const wf = '.github/workflows/floor-reading.yml';
  const script = 'web/scripts/check-sme-count.ts';
  const patch = (line) => `@@ -1,2 +1,3 @@\n context\n+${line}`;
  for (const line of ['await db.insert(ipos).values(row);', 'await redis.del(key);', "sql`UPDATE ipos SET lot_size = 1`",
    'npx tsx scripts/x.ts --apply', 'npm run db:migrate', 'psql "$URL" -c "DELETE FROM ipos"', 'gh workflow run deploy-linux.yml']) {
    assert.equal(writeAdded(patch(line)), true, line);
  }
  for (const line of ['const n = await db.select().from(ipos);', 'run: node scripts/ops/reading.mjs', '--health-cmd "redis-cli ping"',
    '  #   gh workflow run test.yml --ref main', 'npm run seed:force > seed.log']) {
    assert.equal(writeAdded(patch(line)), false, line);
  }
  assert.equal(writeAdded('@@ -1 +1 @@\n-await db.insert(ipos);\n+// gone'), false);
  assert.equal(writeAdded(undefined), true);
  assert.equal(tested('', [wf], { files: [{ filename: wf }] }).length, 1, 'GitHub gave no diff');
  for (const file of [wf, script]) {
    const files = [{ filename: file, patch: patch('npx tsx x.ts --apply') }];
    assert.equal(tested('', [file], { files }).length, 1, file);
    assert.deepEqual(tested(PASS, [file], { files }), [], file);
    assert.deepEqual(tested('', [file], { files: [{ filename: file, patch: patch('echo read') }] }), [], file);
    assert.equal(sameTestedFiles([{ filename: file, sha: 'a', status: 'modified', patch: patch('npx tsx x.ts --apply') }],
      [{ filename: file, sha: 'b', status: 'modified', patch: patch('npx tsx x.ts --apply') }]), false, file);
  }
  const b = body('Review tier: 1', 'Tracker row: B26', `Review: PASS @ ${SHA.slice(0, 9)}`);
  assert.match(check(b, C1, { filenames: [wf], files: [{ filename: wf, patch: patch('run: npm run db:migrate') }] }).errors.join(), /Tester: PASS/);
});
