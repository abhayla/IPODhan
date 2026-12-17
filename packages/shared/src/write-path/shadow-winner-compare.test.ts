import { beforeEach, describe, expect, it } from 'vitest';
import { shadowGate, resetShadowCounters, flushShadowCounters } from './write-gate';
import {
  compareWithWinner, getWinnerCompareCounters, resetWinnerCompareCounters, winnerCompareFromRow,
} from './shadow-winner-compare';

const NOW = new Date('2026-12-17T10:00:00Z');
const stored = { segment: 'MAINBOARD', listingExchanges: ['NSE'], issueType: 'BOOK_BUILDING', lotSize: 100, faceValue: 10, priceRangeMin: null };
const input = winnerCompareFromRow(stored)!;

describe('compareWithWinner (W6b shadow)', () => {
  beforeEach(() => { resetWinnerCompareCounters(); resetShadowCounters(); });

  it('skips with no stored row and with an unknown board', () => {
    expect(compareWithWinner({ lotSize: 50 }, 'NSE', { stored: null })).toEqual({ skipped: 'NO_STORED' });
    expect(compareWithWinner({ lotSize: 50 }, 'NSE', { stored: {}, segment: null })).toEqual({ skipped: 'RULE_SET_UNKNOWN' });
  });

  it('exchange claim beats the stored LEGACY value and is a REPLACE; equal value agrees; blank fills', () => {
    const out = compareWithWinner({ lotSize: 50, faceValue: 10, priceRangeMin: 90, priceRangeMax: 95 }, 'NSE', input, NOW);
    expect('lines' in out && out.lines).toEqual(expect.arrayContaining([
      { field: 'lot_size', outcome: 'REPLACES_STORED' },
      { field: 'face_value', outcome: 'AGREE_STORED' },
      { field: 'price_min', outcome: 'FILLS_BLANK' },
    ]));
  });

  it('price band with a stored band is compared by canonical name (B1)', () => {
    const row = winnerCompareFromRow({ ...stored, priceRangeMin: 85, priceRangeMax: 95 })!;
    const same = compareWithWinner({ priceRangeMin: 85, priceRangeMax: 95 }, 'NSE', row, NOW);
    expect('lines' in same && same.lines).toEqual(expect.arrayContaining([{ field: 'price_min', outcome: 'AGREE_STORED' }, { field: 'price_max', outcome: 'AGREE_STORED' }]));
    const diff = compareWithWinner({ priceRangeMin: 80, priceRangeMax: 90 }, 'NSE', row, NOW);
    expect('lines' in diff && diff.lines).toEqual(expect.arrayContaining([{ field: 'price_min', outcome: 'REPLACES_STORED' }]));
  });

  it('an engine exception is reported as ENGINE_ERROR, not as no fields (W3)', () => {
    expect(compareWithWinner({ lotSize: 50 }, 'NSE', { ...input, stored: new Proxy({}, { get() { throw new Error('x'); } }) })).toEqual({ skipped: 'ENGINE_ERROR' });
  });

  it('a source ranked below LEGACY-or-unranked cannot replace the stored value', () => {
    const out = compareWithWinner({ lotSize: 50 }, 'BSE', { ...input, venue: 'NSE', segment: 'SME' }, NOW);
    // NSE SME: BSE is not a ranked source (D22), so it makes no usable claim.
    expect('lines' in out && out.lines.find((l) => l.field === 'lot_size')?.outcome).not.toBe('REPLACES_STORED');
  });

  it('ignores non-rankable and Date fields and never throws on junk', () => {
    expect(compareWithWinner({ companyName: 'x', openDate: new Date() }, 'NSE', input, NOW)).toEqual({ skipped: 'NO_COMPARABLE_FIELDS' });
    expect(() => compareWithWinner(null as never, 'NSE', input)).not.toThrow();
  });

  it('shadowGate counts the compare per door and source and changes nothing', () => {
    const fields = { lotSize: 50 };
    shadowGate({ door: 'test.door', source: 'NSE', fields, winnerCompare: input });
    expect(fields).toEqual({ lotSize: 50 });
    expect(getWinnerCompareCounters()['test.door|NSE'].byFieldOutcome['lot_size:REPLACES_STORED']).toBe(1);
  });

  it('shadowGate without a compare input records no compare', () => {
    shadowGate({ door: 'test.door2', source: 'NSE', fields: { lotSize: 50 } });
    expect(getWinnerCompareCounters()['test.door2|NSE']).toBeUndefined();
  });

  it('W3: an empty or failed stored-row read is counted as a NO_STORED skip, not dropped', () => {
    expect(winnerCompareFromRow(null)).toEqual({ stored: null });
    shadowGate({ door: 'test.door3', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: winnerCompareFromRow(undefined) });
    const c = getWinnerCompareCounters()['test.door3|NSE'];
    expect(c.compares).toBe(1);
    expect(c.skipped).toEqual({ NO_STORED: 1 });
  });

  it('W5: flushShadowCounters logs the winner counters and then clears them', () => {
    shadowGate({ door: 'test.flush', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: input });
    expect(getWinnerCompareCounters()['test.flush|NSE']).toBeDefined();
    flushShadowCounters();
    expect(getWinnerCompareCounters()).toEqual({});
  });

  it('W6c: winnerSource sets the engine source and the counter key; skipWinnerCompare counts nothing', () => {
    shadowGate({ door: 'filing.door', source: 'DRHP', winnerSource: 'RHP', fields: { lotSize: 50 }, winnerCompare: input });
    expect(getWinnerCompareCounters()['filing.door|RHP']).toBeDefined();
    expect(getWinnerCompareCounters()['filing.door|DRHP']).toBeUndefined();
    shadowGate({ door: 'inner.door', source: 'DRHP', fields: { lotSize: 50 }, winnerCompare: input, skipWinnerCompare: true });
    expect(getWinnerCompareCounters()['inner.door|DRHP']).toBeUndefined();
  });

  it('W6e: each reason for a missing stored row is its own skip; no reason stays NO_STORED', () => {
    for (const reason of ['TXN_BOUND', 'NEW_IPO', 'READ_FAILED'] as const) {
      expect(compareWithWinner({ lotSize: 50 }, 'NSE', winnerCompareFromRow(null, reason))).toEqual({ skipped: reason });
    }
    expect(compareWithWinner({ lotSize: 50 }, 'NSE', winnerCompareFromRow(null))).toEqual({ skipped: 'NO_STORED' });
    expect(winnerCompareFromRow(stored, 'NEW_IPO').skipReason).toBeUndefined();
  });

  it('W6e: shadowGate counts a NEW_IPO insert separately from other skips', () => {
    shadowGate({ door: 'test.new', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: winnerCompareFromRow(null, 'NEW_IPO') });
    shadowGate({ door: 'test.new', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: winnerCompareFromRow(undefined) });
    expect(getWinnerCompareCounters()['test.new|NSE'].skipped).toEqual({ NEW_IPO: 1, NO_STORED: 1 });
  });
});
