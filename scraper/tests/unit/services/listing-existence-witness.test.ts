import { describe, it, expect } from 'vitest';
import { mergeExistenceWitnesses, carryNotListedWitnesses } from '../../../src/services/listing-existence-witness.js';
import { hasListingEvidence } from '@ipodhan/shared/utils/ipo-status-ladder';

const NOW = '2026-12-16T15:00:00.000Z';
const chitt = { source: 'CHITTORGARH', value: '2026-11-10', at: '2026-11-10T00:00:00Z' };
const oldNo = (source: string) => ({ source, value: null, outcome: 'NOT_LISTED', at: '2026-12-01T00:00:00Z' });

describe('mergeExistenceWitnesses (OD-234 answer states)', () => {
  it('NOT_FOUND on both lists writes two fresh NOT_LISTED witnesses and keeps other witnesses', () => {
    const out = mergeExistenceWitnesses([chitt, oldNo('NSE')], 'NOT_FOUND_ON_NSE_OR_BSE', NOW) as Array<Record<string, unknown>>;
    expect(out).toHaveLength(3);
    expect(out[0]).toEqual(chitt);
    expect(out.filter((w) => w.outcome === 'NOT_LISTED').map((w) => w.at)).toEqual([NOW, NOW]);
  });
  it('works from an empty or unreadable witness list', () => {
    expect(mergeExistenceWitnesses(null, 'NOT_FOUND_ON_NSE_OR_BSE', NOW)).toHaveLength(2);
    expect(mergeExistenceWitnesses('x', 'NOT_FOUND_ON_NSE_OR_BSE', NOW)).toHaveLength(2);
  });
  it('FOUND_ON_EXCHANGE removes NOT_LISTED witnesses and writes nothing when there are none', () => {
    expect(mergeExistenceWitnesses([chitt, oldNo('NSE'), oldNo('BSE')], 'FOUND_ON_EXCHANGE', NOW)).toEqual([chitt]);
    expect(mergeExistenceWitnesses([chitt], 'FOUND_ON_EXCHANGE', NOW)).toBeNull();
  });
  it('conflict and undetermined verdicts change nothing (an older answer is not renewed, it ages out)', () => {
    for (const v of ['FOUND_CONFLICT', 'UNDETERMINED_EXCHANGE_LIST_UNAVAILABLE', 'UNDETERMINED_AMBIGUOUS_MATCH'] as const) {
      expect(mergeExistenceWitnesses([oldNo('NSE'), oldNo('BSE')], v, NOW)).toBeNull();
    }
  });
  it('the stored witnesses make the ladder refuse the aged rule: end to end with hasListingEvidence', () => {
    const facts = { listingDate: '2026-11-10', listingDateSource: 'CHITTORGARH', listingPrice: null, today: '2026-12-16', closeDate: '2026-11-05' };
    const w = mergeExistenceWitnesses([chitt], 'NOT_FOUND_ON_NSE_OR_BSE', NOW);
    expect(hasListingEvidence({ ...facts, listingDateWitnesses: [chitt] })).toBe(true);
    expect(hasListingEvidence({ ...facts, listingDateWitnesses: w })).toBe(false);
    expect(hasListingEvidence({ ...facts, listingDateWitnesses: mergeExistenceWitnesses(w, 'FOUND_ON_EXCHANGE', NOW) })).toBe(true);
  });
});

import { carryNotListedWitnesses } from '../../../src/services/listing-existence-witness.js';
import { bseListIsUp, MIN_BSE_ROWS } from '../../../src/services/listing-existence-match.js';

describe('review B2/B3 of PR 1858', () => {
  const nl = (source: string) => ({ source, value: null, outcome: 'NOT_LISTED', at: '2026-12-16T10:00:00.000Z' });
  it('a walk snapshot keeps the stored NOT_LISTED witnesses', () => {
    const out = carryNotListedWitnesses([{ source: 'CHITTORGARH', value: '2026-11-01' }, nl('NSE'), nl('BSE')], [{ source: 'CHITTORGARH', value: '2026-11-02' }]);
    expect(out).toEqual([{ source: 'CHITTORGARH', value: '2026-11-02' }, nl('NSE'), nl('BSE')]);
  });
  it('no stored NOT_LISTED witness leaves the snapshot unchanged', () => {
    const inc = [{ source: 'BSE', value: '2026-11-02' }];
    expect(carryNotListedWitnesses([{ source: 'CHITTORGARH', value: 'x' }], inc)).toBe(inc);
    expect(carryNotListedWitnesses(null, inc)).toBe(inc);
  });
  it('a truncated BSE list is not up', () => {
    expect(bseListIsUp(new Array(MIN_BSE_ROWS - 1).fill({}) as never)).toBe(false);
    expect(bseListIsUp(new Array(MIN_BSE_ROWS).fill({}) as never)).toBe(true);
  });
});

describe('a walk snapshot keeps the exchange answers (OD-259)', () => {
  it('carries the LISTED_ON_EXCHANGE witness over', () => {
    const listed = { source: 'BSE', value: null, outcome: 'LISTED_ON_EXCHANGE', at: '2026-12-22T00:00:00Z' };
    expect(carryNotListedWitnesses([chitt, listed], [chitt])).toEqual([chitt, listed]);
  });
});
