import test from 'node:test';
import assert from 'node:assert/strict';
import { LOOKBACK_DAYS, format, ipoSlugsIn, isProdApply, isRecent, istDay, repairWorkflows, summarise } from '../ops/hand-repair-count.mjs';

const open = new Map([['new-co', '2026-12-10'], ['old-co', '2025-12-17'], ['coming-co', '2026-12-28']]);

test('only an IPO that opened in the 30 days before the write counts', () => {
  assert.equal(isRecent('2026-11-26', '2026-12-26'), true);
  assert.equal(isRecent('2026-11-25', '2026-12-26'), false);
  assert.equal(isRecent('2026-12-28', '2026-12-26'), false);
  assert.equal(isRecent(null, '2026-12-26'), false);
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
  assert.equal(lines.at(-1), 'HAND_REPAIRS_STREAK scope=all days_without_a_change=UNMEASURED days_without_a_change_or_apply_run=UNMEASURED');
});
