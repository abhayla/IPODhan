// The three plan-line checks (E-proc-plan-line-check). The two cases of 23 Dec 2026 they must catch are first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkPlanLines, planSha, waitingRows, waitsOnMergedPr, needsAbhay, closedWithoutProof } from '../ops/lib/plan-lines.mjs';
import { formatPlanReport } from '../ops/decision-coverage.mjs';

const NOW = new Date('2026-12-23T12:00:00Z');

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
  assert.deepEqual(needsAbhay(rows, NOW).map((r) => r.id), ['old', 'unknown']);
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
