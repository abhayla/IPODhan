import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { windowRows, prodCount, falselyDone, staleRows, parseGuardLog, modelRule } from '../ops/red-team-arith.mjs';
import { forecastDay } from '../ops/lib/tracker-rows.mjs';
import { execFileSync } from 'node:child_process';
import { checkCoverage, formatReport } from '../ops/decision-coverage.mjs';
import { mkdirSync } from 'node:fs';
import { checkPlanLines, planSha, waitingRows, waitsOnMergedPr, needsAbhay, closedWithoutProof } from '../ops/lib/plan-lines.mjs';
import { formatPlanReport } from '../ops/decision-coverage.mjs';

const NOW = new Date('2026-12-19T10:00:00Z');
const SCRIPT = fileURLToPath(new URL('../ops/red-team-arith.mjs', import.meta.url));

test('window keeps only rows updated inside the hours', () => {
  const rows = [{ id: 'a', updated_ts: '2026-12-19T08:00:00Z' }, { id: 'b', updated_ts: '2026-12-17T06:45:00Z' }, { id: 'c' }];
  assert.deepEqual(windowRows(rows, NOW, 24), ['a']);
});
test('prodCount takes the first number of the prod text', () => {
  assert.equal(prodCount({ prod: '6 blank now, 323 before the release' }), 6);
  assert.equal(prodCount({ prod: '0 left in this class; 9 accepted' }), 0);
  assert.equal(prodCount({ prod: '1,204 rows' }), 1204);
  assert.equal(prodCount({ prod: 'clean' }), null);
  assert.equal(prodCount({ prod: 'in A6 and E1683, after release 2: 4 left' }), 4);
  assert.equal(prodCount({ prod: 'PR 1780 and OD-187 only' }), null);
});
test('a done row with production count above 0 is falsely done; no number is unparsed, not ok', () => {
  const rows = [{ id: 'x', triage: 'DONE', prod: '3 left' }, { id: 'y', truth: 'DONE', prod: '0 left' }, { id: 'z', status: 'Verified on production', prod: 'fine' }, { id: 'o', prod: '5 left' }];
  const r = falselyDone(rows);
  assert.equal(r.out.length, 1);
  assert.match(r.out[0], /^x /);
  assert.deepEqual(r.unparsed, ['z']);
});
test('forecast day prefers the ISO forecast, falls back to the eta text', () => {
  assert.equal(forecastDay({ current_forecast: '2026-12-20', eta: 'Tue 15 Dec' }, NOW), '2026-12-20');
  assert.equal(forecastDay({ current_forecast: 'Done', eta: 'Tue 15 Dec (estimate)' }, NOW), '2026-12-15');
  assert.equal(forecastDay({ eta: 'soon' }, NOW), null);
  assert.equal(forecastDay({ eta: 'Fri 2 Jan (estimate)' }, NOW), '2027-01-02');
});
test('stale working_now, past ETA and missing owner are found on open rows only', () => {
  const rows = [
    { id: 'w', working_now: true, updated_ts: '2026-12-17T00:00:00Z', owner: 'T', current_forecast: '2026-12-25' },
    { id: 'e', owner: 'T', current_forecast: '2026-12-18', updated_ts: '2026-12-19T09:00:00Z' },
    { id: 'n', owner: '', current_forecast: '2026-12-25' },
    { id: 'd', triage: 'DONE', working_now: true, updated_ts: '2026-12-01T00:00:00Z', current_forecast: '2026-12-01' },
  ];
  const s = staleRows(rows, NOW, 24);
  assert.deepEqual(s.staleWorking, ['w']);
  assert.deepEqual(s.pastEta, ['e (2026-12-18)']);
  assert.deepEqual(s.noOwner, ['n']);
});
test('guard COUNT lines split WORSE from NEW-ENTITY (signal-ownership R1)', () => {
  const log = [
    'noise',
    '  COUNT freshIssueCr blank: 0 -> 4 | WORSE (in both runs): none | NEW-ENTITY (not in baseline): a-ltd, b-ltd',
    '  COUNT lot differ: 2 -> 3 | WORSE (in both runs): c-ltd | NEW-ENTITY (not in baseline): none',
  ].join('\n');
  const c = parseGuardLog(log);
  assert.equal(c.length, 2);
  assert.deepEqual(c[0].worse, []);
  assert.deepEqual(c[0].newEntities, ['a-ltd', 'b-ltd']);
  assert.deepEqual(c[1].worse, ['c-ltd']);
});
test('model rule: empty model, same model as author, Fable briefs; seed records ignored', () => {
  const m = modelRule(
    [{ id: 'r1', model: 'opus', author_model: 'sonnet' }, { id: 'r2', model: 'sonnet', author_model: 'sonnet' }, { id: 'r3', model: '' }, { id: 'r4', model: 'fable', author_model: 'sonnet' }, { id: 'r5', seed: true }],
    [{ name: 'a.md', text: 'model: opus' }, { name: 'b.md', text: 'name: b\nmodel: fable-5-2' }],
  );
  assert.deepEqual(m.sameModel, ['r2']);
  const mixed = modelRule([{ id: 'x', model: 'claude-sonnet-5-5', author_model: 'sonnet-5.5' }, { id: 'y', model: 'Opus 5.5', author_model: 'sonnet-5.5' }], []);
  assert.deepEqual(mixed.sameModel, ['x']);
  assert.deepEqual(m.noModel, ['r3']);
  assert.deepEqual(m.fable, ['r4']);
  assert.deepEqual(m.fableBriefs, ['b.md']);
});
test('CLI: missing inputs print unmeasured, never ok; no input exits 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rta-'));
  const f = join(dir, 't.jsonl');
  writeFileSync(f, JSON.stringify({ id: 'A', data: { id: 'A', owner: 'T', updated_ts: '2026-12-19T09:00:00Z', current_forecast: '2026-12-25' } }));
  const r = spawnSync('node', [SCRIPT, '--tracker', f, '--agents-dir', join(dir, 'none'), '--now', NOW.toISOString()], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^ok: window 1 of 1/);
  assert.match(r.stdout, /unmeasured: 1 \(no --guard-log\)/);
  assert.match(r.stdout, /unmeasured: 5b/);
  assert.equal(spawnSync('node', [SCRIPT], { encoding: 'utf8' }).status, 2);
});

// decision-coverage.mjs: the second script the morning red-team runs.
const coverageNow = new Date('2026-12-23T06:00:00Z');
const decision = (id, extra = {}) => ({ id, status: 'decided', ts: '2026-12-22T10:00:00Z', module: 'M-ID', decision: 'Something', ...extra });
const mergedPr = (number, extra = {}) => ({ number, title: `pr ${number}`, body: '', merged_at: '2026-12-22T12:00:00Z', ...extra });
const runCoverage = (input) => checkCoverage({ decisions: [], rows: [], plans: [], prs: [], ...input }, { now: coverageNow });

test('a decision is covered by a row, a plan, a PR or covered_by; the rest are listed', () => {
  const r = runCoverage({
    decisions: [decision('D64'), decision('D65'), decision('D66'), decision('D67', { covered_by: 'none: owner preference' }), decision('D68'),
      decision('D69', { status: 'open' }), decision('D2', { ts: '2026-12-01T00:00:00Z' })],
    rows: [{ id: 'E-x', status: 'Done', next_step: 'per D64' }],
    plans: [{ id: 'M-ID', design: 'see D65' }],
    prs: [mergedPr(2070, { body: 'Implements D66' })],
  });
  assert.deepEqual(r.uncovered.map((x) => x.id), ['D68']);
});

test('D6 is not covered by D64, nor by the tracker row that happens to be called D6', () => {
  const r = runCoverage({ decisions: [decision('D6')], rows: [{ id: 'D6', status: 'Done', title: 'D6 admin switch' }, { id: 'E-y', status: 'Done', title: 'D64' }] });
  assert.deepEqual(r.uncovered.map((x) => x.id), ['D6']);
});

test('a plan still PROPOSED after a later approval in its module is stale', () => {
  const plan = { id: 'M-ID', status: 'PROPOSED, waiting for Abhay (18 Dec 2026)', updated: '18 Dec 2026 IST' };
  assert.equal(runCoverage({ plans: [plan], decisions: [decision('D66', { decision: 'Identity build approved' })] }).stalePlans.length, 1);
  assert.equal(runCoverage({ plans: [plan], decisions: [decision('D66', { decision: 'Identity build approved', module: 'M-DOC' })] }).stalePlans.length, 0);
  assert.equal(runCoverage({ plans: [plan], decisions: [decision('D40', { decision: 'Approved', ts: '2026-12-17T10:00:00Z' })] }).stalePlans.length, 0);
});

test('a row still in progress or not started is stale only when every PR it names is merged', () => {
  const r = runCoverage({
    rows: [
      { id: 'a', status: 'In progress', pr: '2001, 2002' },
      { id: 'b', status: 'Not started', pr: '2001 (tier 2); 2003' },
      { id: 'c', status: 'Approved (D74), not started', pr: '2002' },
      { id: 'd', status: 'Merged, not deployed', pr: '2001' },
    ],
    prs: [mergedPr(2001), mergedPr(2002), mergedPr(2003, { merged_at: null })],
  });
  assert.deepEqual(r.staleRows.map((x) => x.id), ['a', 'c']);
});

test('merged PRs in the window that no row names in pr are listed', () => {
  const r = runCoverage({
    rows: [{ id: 'a', status: 'Done', pr: '2001', next_step: 'also 2002' }],
    prs: [mergedPr(2001), mergedPr(2002), mergedPr(1500, { merged_at: '2026-12-10T00:00:00Z' })],
  });
  assert.deepEqual(r.unnamedPrs.map((x) => x.number), [2002]);
});

test('recent open rows with no module or issue_type are listed; old and done ones are not', () => {
  const base = { status: 'Open', updated_ts: '2026-12-23T01:00:00Z' };
  const r = runCoverage({
    rows: [
      { id: 'a', ...base },
      { id: 'b', ...base, module: 'M-ID' },
      { id: 'c', ...base, module: 'M-ID', issue_type: 'data' },
      { id: 'd', ...base, status: 'Done' },
      { id: 'e', ...base, updated_ts: '2026-12-01T00:00:00Z' },
    ],
  });
  assert.deepEqual(r.untagged.map((x) => x.id), ['a', 'b']);
});

test('the report gives counts and at most 20 lines, decisions first', () => {
  const r = runCoverage({
    decisions: [decision('D68')],
    rows: Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, status: 'Open', updated_ts: '2026-12-23T01:00:00Z' })),
  });
  const lines = formatReport(r).split('\n');
  assert.match(lines[0], /decisions not covered 1.*rows untagged 40/);
  assert.equal(lines.length, 22);
  assert.match(lines[1], /D68/);
  assert.match(lines.at(-1), /21 more/);
});

test('CLI reads tracker exports and a PR file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cov-'));
  const f = (name, text) => { writeFileSync(join(dir, name), text); return join(dir, name); };
  const out = execFileSync(process.execPath, ['scripts/ops/decision-coverage.mjs',
    '--decisions', f('d', JSON.stringify({ id: 'D68', data: decision('D68') })),
    '--rows', f('r', '{"id":"E-a","status":"Done"}'), '--plans', f('p', '{"id":"M-ID"}'), '--prs', f('prs', '[]'), '--now', coverageNow.toISOString()], { encoding: 'utf8' });
  assert.match(out, /decisions not covered 1/);
});

// The plan-line checks of decision-coverage.mjs (E-proc-plan-line-check); the first two are the cases of 23 Dec 2026.
const PLAN_NOW = new Date('2026-12-23T12:00:00Z');

function project(checklistBody, { sha } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'plan-lines-'));
  mkdirSync(join(root, 'document-reading'));
  const plan = 'the approved plan\n';
  writeFileSync(join(root, 'document-reading', 'plan-2026-12-23.md'), plan);
  const checklist = join(root, 'document-reading', 'plan-2026-12-23.checklist.txt');
  writeFileSync(checklist, `# plan: plan-2026-12-23.md sha256:${sha ?? planSha(plan)}\n${checklistBody}`);
  return { root, config: { checklists: [checklist], fixplans: [], plansSince: '2026-12-23' } };
}

test('six approved document reading items with no task are all reported', () => {
  const ids = [102, 103, 104, 105, 106, 107].map((n) => `PL-DOC-${n}`);
  const { config } = project(`PL-DOC-101 | answer files\n${ids.map((id) => `${id} | item`).join('\n')}\n`);
  const rows = [{ id: 'E-DOC-pr1', plan_lines: 'PL-DOC-101' }];
  assert.deepEqual(checkPlanLines({ config, rows, fixplans: [] }).missing, ids);
});

test('a row blocked on two merged PRs is reported', () => {
  const row = { id: 'E-bse-market-maker-doc', next_step: "After PRs 2043 and 2037 merge: extract 'Market Maker Reservation Portion' shares" };
  assert.deepEqual(waitingRows([row], new Set([2043, 2037])).map((r) => r.id), ['E-bse-market-maker-doc']);
  assert.deepEqual(waitingRows([row], new Set([2043])), []);
});

test('waiting for a release, a proof or an open row is a real wait, and a done row is left alone', () => {
  const merged = new Set([2043]);
  assert.equal(waitsOnMergedPr({ next_step: 'After PR 2043 is live: dry run' }, merged), null);
  assert.equal(waitsOnMergedPr({ next_step: 'Start when PR 2043 and row E-mockup-mcap-pe are merged' }, merged), null);
  assert.ok(waitsOnMergedPr({ triage: 'BLOCKED: same files as PR 2043; unblocks when it merges' }, merged));
  assert.deepEqual(waitingRows([{ id: 'X', status: 'Done', next_step: 'after PR 2043' }], merged), []);
});

test('a covered or closed line is not reported, and one id is not found inside another', () => {
  const { config } = project('PL-DOC-1 | a\nPL-DOC-10 | b\nPL-DOC-11 | c | closed: no proven source\n');
  const out = checkPlanLines({ config, rows: [{ id: 'E-x', scope: 'does PL-DOC-10.' }], fixplans: [] });
  assert.deepEqual(out.missing, ['PL-DOC-1']);
});

test('an unreadable checklist or fixplan is named, never passed silently', () => {
  const config = { checklists: ['/nowhere/plan.checklist.txt'], fixplans: ['M-DOC'], plansSince: '2026-12-23' };
  const out = checkPlanLines({ config, rows: [], fixplans: [] });
  assert.equal(out.unreadable.length, 2);
  const text = formatPlanReport({ plan: out, waiting: [], abhay: [], unproved: [] });
  assert.match(text, /unreadable 2/);
  assert.match(text, /UNREADABLE, not checked: \/nowhere\/plan\.checklist\.txt \(ENOENT\)/);
});

test('a changed plan and a new plan with no checklist are reported', () => {
  const { root, config } = project('PL-DOC-1 | a\n', { sha: '000000000000' });
  writeFileSync(join(root, 'document-reading', 'mockup-plan-2026-12-24.md'), 'new');
  writeFileSync(join(root, 'document-reading', 'old-plan-2026-12-01.md'), 'old');
  const out = checkPlanLines({ config, rows: [{ id: 'E-x', plan_lines: 'PL-DOC-1' }], fixplans: [] });
  assert.equal(out.changed.length, 1);
  assert.deepEqual(out.unlisted, [join(root, 'document-reading', 'mockup-plan-2026-12-24.md')]);
});

test('fixplan PRs need a merge, a named row or a row that carries <module>:<id>', () => {
  const fixplans = [{ id: 'M-DOC', prs: [
    { id: '1a', state: 'PR 2043 merged' },
    { id: '1b', state: 'being built, row E-DOC-pr1b' },
    { id: '1c', state: 'not started' },
    { id: '2', state: 'not started' },
  ] }];
  const rows = [{ id: 'E-DOC-pr1b' }, { id: 'E-y', plan_lines: 'M-DOC:2' }];
  const config = { checklists: [], fixplans: ['M-DOC'], plansSince: '2026-12-23' };
  assert.deepEqual(checkPlanLines({ config, rows, fixplans }).missing, ['M-DOC:1c']);
});

test('needs_abhay is listed when older than 2 days or of unknown age', () => {
  const rows = [
    { id: 'old', needs_abhay: true, created: '19 Dec 2026, 10:00 IST' },
    { id: 'new', needs_abhay: true, created: '23 Dec 2026, 10:00 IST' },
    { id: 'unknown', needs_abhay: 'True' },
    { id: 'no', needs_abhay: 'False' },
  ];
  assert.deepEqual(needsAbhay(rows, PLAN_NOW).map((r) => r.id), ['old', 'unknown']);
});

test('a decision whose covering row is closed without proof is reported', () => {
  const decisions = [
    { id: 'D1', status: 'decided', covered_by: ['E-a', 'PR 2086'] },
    { id: 'D2', status: 'decided', covered_by: 'E-b' },
    { id: 'D3', status: 'decided', covered_by: 'E-c' },
  ];
  const rows = [{ id: 'E-a', status: 'Done' }, { id: 'E-b', status: 'Done', proof: 'run 1' }, { id: 'E-c', status: 'In progress' }];
  assert.deepEqual(closedWithoutProof(decisions, rows), ['D1>E-a']);
});
