import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clashes, dropped, odIds } from '../check-od-unique.mjs';
import { GATE_FILES } from '../review-tiers.mjs';

const spec = (...ids) => ids.map((id) => `| ${id} | words | date | here | check |`).join('\n');

test('a number another PR put on main since this branch left it is refused', () => {
  assert.deepEqual(clashes({ base: spec('OD-1'), head: spec('OD-1', 'OD-2'), main: spec('OD-1', 'OD-2') }), ['OD-2']);
});

test('the next free number passes, and so does editing an old row', () => {
  assert.deepEqual(clashes({ base: spec('OD-1'), head: spec('OD-1', 'OD-3'), main: spec('OD-1', 'OD-2') }), []);
});

test('a decision row removed by the PR is refused, even when another is added', () => {
  assert.deepEqual(dropped({ base: spec('OD-1', 'OD-2'), head: spec('OD-2', 'OD-3') }), ['OD-1']);
  assert.deepEqual(dropped({ base: spec('OD-1'), head: spec('OD-1', 'OD-2') }), []);
});

test('the same new number twice in one PR is refused', () => {
  assert.deepEqual(clashes({ base: spec('OD-1'), head: spec('OD-1', 'OD-2', 'OD-2'), main: spec('OD-1') }), ['OD-2']);
});

test('the real spec is read and has no duplicate', () => {
  const ids = odIds(readFileSync(new URL('../../../docs/design/data-sourcing-pull-model.md', import.meta.url), 'utf8'));
  assert.ok(ids.length > 270);
  assert.equal(new Set(ids).size, ids.length);
});

test('the required check runs it, and changing it alone is tier 1', () => {
  const yml = readFileSync(new URL('../../../.github/workflows/review-gate.yml', import.meta.url), 'utf8');
  assert.match(yml, /node scripts\/ci\/check-od-unique\.mjs/);
  assert.ok(GATE_FILES.includes('scripts/ci/check-od-unique.mjs'));
});
