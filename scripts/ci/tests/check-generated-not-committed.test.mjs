import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { committed, readFault, GENERATED } from '../check-generated-not-committed.mjs';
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

const at = (changed, head = 'abc') => ({ head, changed });
const one = [{ status: 'added', filename: 'a' }];

test('a join PR with 0 files listed and 0 counted is read correctly (PR 2454)', () => {
  assert.equal(readFault([], at(0), at(0)), null);
  assert.equal(readFault(one, at(1), at(1)), null);
});

test('a failed or partial read fails', () => {
  assert.match(readFault([], at(3), at(3)), /listed 0/);
  assert.match(readFault(one, at(3), at(3)), /listed 1/);
});

test('a missing changed_files number fails', () => {
  assert.ok(readFault([], at(undefined), at(undefined)));
  assert.ok(readFault([], at(null), at(null)));
});

test('a list longer than the count, or a count or head that moved, fails', () => {
  assert.match(readFault(one, at(0), at(0)), /counts 0/);
  assert.ok(readFault([], at(0), at(1)));
  assert.match(readFault([], at(0), at(0, 'def')), /head moved/);
  assert.match(readFault([], at(0, ''), at(0, '')), /head moved/);
});
