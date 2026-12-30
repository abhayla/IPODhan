import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { walkStore, summarise, keptBecause } from '../audit-document-store-size.mjs';

test('totals by folder, type and age; nothing on disk changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'store-'));
  mkdirSync(join(dir, 'ipo-a'));
  writeFileSync(join(dir, 'ipo-a', 'RHP-0123abcd.pdf'), 'x'.repeat(30));
  writeFileSync(join(dir, 'ipo-a', 'DRHP-0123abce.pdf.tmp-7'), 'x'.repeat(5));
  const { folders, errors } = walkStore(dir);
  const s = summarise(folders, Date.now());
  assert.deepEqual(errors, []);
  assert.equal(s.bytes, 35);
  assert.equal(s.byType.get('RHP').bytes, 30);
  assert.equal(s.byType.get('leftover .tmp').bytes, 5);
  assert.equal(s.byAge.get('0-7 days').files, 2);
  assert.equal(readdirSync(join(dir, 'ipo-a')).length, 2);
});

test('an orphan folder and a hidden row are named without asking the purge decision', () => {
  const never = () => assert.fail('decision must not be called');
  assert.match(keptBecause(undefined, never, {}), /orphan/);
  assert.match(keptBecause({ purge_eligible: false }, never, {}), /never visits/);
});

test('the script cannot write or delete', () => {
  const src = readFileSync(new URL('../audit-document-store-size.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\b(writeFile|rm|rmSync|unlink|unlinkSync|rename|INSERT|UPDATE|DELETE)\b/);
  assert.match(src, /BEGIN READ ONLY/);
});
