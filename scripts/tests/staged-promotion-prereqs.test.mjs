// Self-test for scripts/deploy/staged-promotion-prereqs.mjs. Pure functions only;
// the end-to-end rehearsal (prod-state DB -> staged migrate -> backfill -> real
// migrate) is recorded in the PR that added this helper.
// Run: node --test scripts/tests/staged-promotion-prereqs.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isPromotionPending, promotionEntry, stageMigrations } from '../deploy/staged-promotion-prereqs.mjs';

const journal = {
  version: '7',
  dialect: 'postgresql',
  entries: [
    { idx: 0, tag: 'a', when: 100 },
    { idx: 1, tag: 'b', when: 200 },
    { idx: 2, tag: 'promo', when: 300 },
    { idx: 3, tag: 'after', when: 400 },
  ],
};

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-promo-'));
  const mig = path.join(dir, 'migrations');
  fs.mkdirSync(path.join(mig, 'meta'), { recursive: true });
  fs.writeFileSync(path.join(mig, 'meta', '_journal.json'), JSON.stringify(journal));
  for (const t of ['a', 'b', 'promo', 'after']) fs.writeFileSync(path.join(mig, `${t}.sql`), `-- ${t}`);
  return { dir, mig };
}

test('pending when the database is older than the promotion, or has no migrations table', () => {
  assert.equal(isPromotionPending(null, journal, 'promo'), true);
  assert.equal(isPromotionPending(200, journal, 'promo'), true);
});

test('applied once the database holds the promotion or anything newer', () => {
  assert.equal(isPromotionPending(300, journal, 'promo'), false);
  assert.equal(isPromotionPending(400, journal, 'promo'), false);
});

test('an unknown promotion tag fails loudly instead of reading as applied', () => {
  assert.throws(() => promotionEntry(journal, 'missing'), /not in the journal/);
});

test('stage keeps only the entries before the promotion and copies every file', () => {
  const { dir, mig } = fixture();
  const out = path.join(dir, 'staged');
  assert.equal(stageMigrations(mig, 'promo', out), 2);
  const kept = JSON.parse(fs.readFileSync(path.join(out, 'meta', '_journal.json'), 'utf8'));
  assert.deepEqual(kept.entries.map((e) => e.tag), ['a', 'b']);
  assert.ok(fs.existsSync(path.join(out, 'promo.sql')));
  const original = JSON.parse(fs.readFileSync(path.join(mig, 'meta', '_journal.json'), 'utf8'));
  assert.equal(original.entries.length, 4, 'the release journal is never modified');
});

test('stage refuses a non-empty output dir and a promotion at index 0', () => {
  const { dir, mig } = fixture();
  const out = path.join(dir, 'staged');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'x'), '1');
  assert.throws(() => stageMigrations(mig, 'promo', out), /not empty/);
  assert.throws(() => stageMigrations(mig, 'a', path.join(dir, 'other')), /first journal entry/);
});
