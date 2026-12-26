import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { LOOKBACK_DAYS, NON_WRITE_ACTIONS, UNKNOWN_IPO, WRITES_SQL, format, ipoSlugsIn, isProdApply, isRecent, istDay, repairWorkflows, summarise } from '../ops/hand-repair-count.mjs';
import { WATCHED } from '../ops/scheduled-staleness.mjs';

const open = new Map([['new-co', '2026-12-10'], ['old-co', '2025-12-17'], ['coming-co', '2026-12-28']]);

test('a new IPO is one not yet open, undated, or opened in the 30 days before the write', () => {
  assert.equal(isRecent('2026-11-26', '2026-12-26'), true);
  assert.equal(isRecent('2026-11-25', '2026-12-26'), false);
  assert.equal(isRecent('2026-12-28', '2026-12-26'), true);
  assert.equal(isRecent(null, '2026-12-26'), true);
});

test('a day is the IST day: 20:00 UTC belongs to the next day', () => {
  assert.equal(istDay('2026-12-25T20:00:00Z'), '2026-12-26');
});

test('new30 ignores old IPOs, all keeps them, and one IPO counts once a day', () => {
  const s = summarise(
    [
      { day: '2026-12-22', slug: 'new-co', trace: 'db' },
      { day: '2026-12-22', slug: 'new-co', trace: 'db' },
      { day: '2026-12-25', slug: 'old-co', trace: 'db' },
    ],
    open,
    '2026-12-26'
  );
  assert.deepEqual(s.new30.days[4].changed, ['new-co']);
  assert.deepEqual(s.new30.days[1].changed, []);
  assert.deepEqual(s.all.days[1].changed, ['old-co']);
  assert.equal(s.new30.streakChanged, 3);
  assert.equal(s.all.streakChanged, 0);
});

test('an IPO a run only named is not a change, but still breaks the with-runs streak', () => {
  const s = summarise([{ day: '2026-12-25', slug: 'new-co', trace: 'run' }], open, '2026-12-26');
  assert.deepEqual(s.new30.days[1], { day: '2026-12-25', changed: [], named: ['new-co'], unattributed: 0 });
  assert.equal(s.new30.streakChanged, LOOKBACK_DAYS);
  assert.equal(s.new30.streakWithRuns, 0);
});

test('an apply run that names no IPO breaks the with-runs streak', () => {
  const s = summarise([{ day: '2026-12-25', slug: null, trace: 'run' }], open, '2026-12-26');
  assert.equal(s.new30.streakWithRuns, 0);
  assert.equal(s.new30.days[1].unattributed, 1);
});

test('only a prod apply run is a repair', () => {
  assert.equal(isProdApply('  SLOT: prod\n  APPLY: true\n'), true);
  assert.equal(isProdApply('  SLOT: prod\n  APPLY: false\n'), false);
  assert.equal(isProdApply('  SLOT: staging\n  APPLY: true\n'), false);
});

test('slugs are matched whole, never as part of a longer slug', () => {
  assert.deepEqual(ipoSlugsIn('fixed new-co-ltd and old-co.', ['new-co', 'old-co']), ['old-co']);
});

test('repair workflows are every repair-* file plus the named correction tools', () => {
  assert.deepEqual(repairWorkflows(['ci.yml', 'repair-bank-names.yml', 'correct-field.yml']), [
    'correct-field.yml',
    'repair-bank-names.yml',
  ]);
});

test('an unreadable trace is UNMEASURED, never a zero streak', () => {
  const lines = format(summarise([], open, '2026-12-26'), ['trace=actions cause=GitHub 403']);
  assert.ok(lines.includes('HAND_REPAIRS_NEW_IPOS_ONLY days_without_a_repair_on_a_new_ipo=UNMEASURED (older IPOs excluded, not the answer)'));
  assert.ok(lines.includes('HAND_REPAIRS_ANSWER days_without_a_hand_repair=UNMEASURED'));
});

test('a saved admin override and an identity hold release (no ipo_id) are counted', () => {
  assert.match(WRITES_SQL, /FROM ipo_field_overrides/);
  assert.match(WRITES_SQL, /w\.ipo_id IS NULL AND i\.slug = w\.slug/);
});

test('every workflow with an apply input is on the repair list', () => {
  const files = readdirSync('.github/workflows');
  const withApply = files.filter((f) => /^ {6}apply:\s*$/m.test(readFileSync(`.github/workflows/${f}`, 'utf8')));
  assert.ok(withApply.length > 20);
  assert.deepEqual(withApply.filter((f) => !repairWorkflows(files).includes(f)), []);
});

test('the floor reading keeps one job: its readers take the first job for the floor verdict', () => {
  const jobs = readFileSync('.github/workflows/floor-reading.yml', 'utf8').split(/^jobs:\s*$/m)[1];
  assert.deepEqual(jobs.match(/^ {2}[a-z][a-z0-9_-]*:\s*$/gm).map((j) => j.trim()), ['floor:']);
});

test('the daily count runs on a schedule that the staleness check watches', () => {
  const entry = WATCHED.find((w) => w.file === 'hand-repair-count.yml');
  assert.equal(entry?.maxAgeHours, 26);
  assert.match(readFileSync(new URL('../../.github/workflows/hand-repair-count.yml', import.meta.url), 'utf8'), /cron:/);
});

// 26 Dec 2026: Maruti's price and Net Pix's price and issue size were corrected on prod (correct-field.yml) and the
// reading still said two days without a hand repair, because a streak stopped at yesterday.
const today2612 = new Map([['maruti-interior-products-ltd', '2022-02-03'], ['net-pix-shorts-digital-media-ltd', '2020-11-18']]);
const todaysRepairs = [
  { day: '2026-12-26', slug: 'maruti-interior-products-ltd', trace: 'db' },
  { day: '2026-12-26', slug: 'net-pix-shorts-digital-media-ltd', trace: 'db' },
  { day: '2026-12-26', slug: 'net-pix-shorts-digital-media-ltd', trace: 'run' },
];

test('a repair made today gives 0 days, on any IPO however old', () => {
  const lines = format(summarise(todaysRepairs, today2612, '2026-12-26'), []);
  assert.ok(lines.includes('HAND_REPAIRS_ANSWER days_without_a_hand_repair=0'));
  assert.ok(!lines.some((l) => /days_without\w*=[1-9]/.test(l) && !l.includes('NEW_IPOS_ONLY')), 'no other line may claim a clean day');
});

test('a prod apply run that left no audit row also gives 0 days', () => {
  const lines = format(summarise([todaysRepairs[2]], today2612, '2026-12-27'), []);
  assert.ok(lines.includes('HAND_REPAIRS_ANSWER days_without_a_hand_repair=0'));
});

test('every admin action counts unless it is known to write no IPO data', () => {
  for (const action of ['Field Updated', 'Exchange Override', 'Conflict Resolved', 'IPO Locked', 'Relaunch Cleared']) {
    assert.ok(!NON_WRITE_ACTIONS.includes(action), action);
  }
  assert.match(WRITES_SQL, /NOT \(action_type = ANY\(\$2\)\)/);
  assert.match(WRITES_SQL, new RegExp(`LEFT JOIN ipos[\\s\\S]*`));
  assert.match(WRITES_SQL, new RegExp(`COALESCE\\(i\\.slug, '${UNKNOWN_IPO}'\\)`));
});

test('a new IPO named only by an apply run is not called clean on the new-IPO line either', () => {
  const lines = format(summarise([{ day: '2026-12-26', slug: 'new-co', trace: 'run' }], open, '2026-12-26'), []);
  assert.ok(lines.includes('HAND_REPAIRS_NEW_IPOS_ONLY days_without_a_repair_on_a_new_ipo=0 (older IPOs excluded, not the answer)'));
});

// A revenue or anchor-share edit logs the same row labels before and after.
test('an edit whose logged old and new values are equal is still counted', () => {
  assert.doesNotMatch(WRITES_SQL, /old_value/);
});
