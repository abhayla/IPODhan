import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../ops/promises.py');
// the 27 Dec check of Monday's pages (row E-upcoming-28dec-complete), skipped that morning and done by hand at 09:10
const MONDAY = {
  id: 'P-28dec-pages-check',
  data: { what: "Check Monday's four IPO pages", row: 'E-upcoming-28dec-complete', owner: 'Coordinator',
    due: '2026-12-27T08:30:00+05:30', done_at: '2026-12-27T09:10:00+05:30' },
};

function run(text, now) {
  const file = join(mkdtempSync(join(tmpdir(), 'promises-')), 'p.json');
  writeFileSync(file, text);
  const r = spawnSync('python3', [script, file, '--now', now], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

test('the skipped check reads MISSED before it was done, LATE after, and drops out a day later', () => {
  const file = JSON.stringify([MONDAY]);
  assert.match(run(file, '2026-12-27T09:00:00+05:30'), /MISSED\s+P-28dec-pages-check.*due 27 Dec 08:30 IST/);
  assert.match(run(file, '2026-12-27T14:00:00+05:30'), /LATE\s+P-28dec-pages-check.*done 27 Dec 09:10 IST/);
  assert.match(run(file, '2026-12-29T14:00:00+05:30'), /PROMISES open=0 missed=0 late=0 undated=0/);
  assert.match(run(file, '2026-12-27T08:00:00+05:30'), /missed=0/);
});

test('an open promise past due is missed, one still ahead is not, one without a time is never dropped', () => {
  const docs = [
    { what: 'a', due: '2026-12-26T10:00:00+05:30' },
    { what: 'b', due: '2026-12-30T10:00:00+05:30' },
    { what: 'c', due: '27 Dec' },
  ];
  const out = run(docs.map((d) => JSON.stringify(d)).join('\n'), '2026-12-27T10:00:00+05:30');
  assert.match(out, /MISSED.*: a /);
  assert.match(out, /UNDATED.*: c /);
  assert.match(out, /PROMISES open=3 missed=1 late=0 undated=1/);
});
