import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { walkStore, summarise, keptBecause, classifyFiles, dryRunRemoval } from '../audit-document-store-size.mjs';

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

test('copies, rowless files and saved-again files are told apart', () => {
  const now = Date.now();
  const file = (name) => ({ name, bytes: 10, mtime: now });
  const folders = new Map([['a', [file('RHP-0123abcd.pdf'), file('PROSPECTUS-0123abcd.pdf'), file('DRHP-ffffffff.pdf')]]]);
  const docs = [{ ipo_id: 'a', sha256: `0123abcd${'0'.repeat(56)}`, created_at: new Date(now - 30 * 86_400_000) }];
  const c = classifyFiles(folders, docs, now);
  assert.equal(c.extraCopies.files, 1);
  assert.equal(c.noRow.files, 1);
  assert.equal(c.recentOlderDocument.files, 2);
  assert.equal(c.recentNoRow.files, 1);
});

test('D292 dry run: lists what the given decision removes; a hidden or unknown folder is kept', () => {
  const folders = ['old', 'new', 'hidden', 'orphan'].map((name) => ({ name, files: 1, bytes: 10 }));
  const row = (purge_eligible, close_date) => ({ purge_eligible, close_date, status: 'LISTED' });
  const byId = new Map([['old', row(true, '2026-01-01')], ['new', row(true, '2026-12-30')], ['hidden', row(false, '2026-01-01')]]);
  const verdict = ({ closeDate }) => (closeDate < '2026-06-01' ? 'remove' : 'within_month');
  const plan = dryRunRemoval(folders, byId, verdict, '2026-12-31');
  assert.deepEqual(plan.remove.map((f) => f.name), ['old']);
  assert.deepEqual(plan.kept.map((f) => [f.name, f.why]), [['new', 'within_month'], ['hidden', 'not an IPO or hidden'], ['orphan', 'no IPO row']]);
  const workflow = readFileSync(new URL('../../.github/workflows/document-gaps-reading.yml', import.meta.url), 'utf8');
  assert.match(workflow, /sparse-checkout: \|\s+scripts\s+scraper\/src\/services\s/);
});
