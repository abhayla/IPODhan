import { beforeEach, describe, expect, it } from 'vitest';
import { shadowGate, resetShadowCounters } from './write-gate';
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

  it('shadowGate without a stored row records no compare', () => {
    shadowGate({ door: 'test.door2', source: 'NSE', fields: { lotSize: 50 } });
    expect(getWinnerCompareCounters()['test.door2|NSE']).toBeUndefined();
  });
});
