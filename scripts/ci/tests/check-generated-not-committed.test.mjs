import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { committed, GENERATED } from '../check-generated-not-committed.mjs';
import { GATE_FILES } from '../review-tiers.mjs';

const read = (p) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');

test('adding or changing a generated page is refused, removing it is not', () => {
  for (const status of ['added', 'modified', 'renamed']) assert.deepEqual(committed([{ status, filename: GENERATED[0] }]), [GENERATED[0]]);
  assert.deepEqual(committed([{ status: 'removed', filename: GENERATED[1] }, { status: 'modified', filename: 'README.md' }]), []);
});

test('both files are ignored by git, the required check runs this, and changing it alone is tier 1', () => {
  const ignored = read('.gitignore').split(/\r?\n/);
  for (const f of GENERATED) assert.ok(ignored.includes(f), f);
  assert.match(read('.github/workflows/review-gate.yml'), /node scripts\/ci\/check-generated-not-committed\.mjs/);
  assert.ok(GATE_FILES.includes('scripts/ci/check-generated-not-committed.mjs'));
});
