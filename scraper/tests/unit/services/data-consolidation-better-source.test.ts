/** D203 fix 1: the decisions behind "a better source replaces a live value". */
import { describe, it, expect } from 'vitest';
import { exchangeRevisedItsBand, sameIpoBySymbol } from '../../../../packages/shared/src/repositories/ipo-source-keys';
import { datePairRefused } from '../../../src/services/live-same-ipo-rules.js';
import { breaksTimetable } from '../../../src/services/data-consolidation-service.js';
import { tentativeDateRefusal } from '../../../src/services/document-tentative-dates.js';
import { getSourcePriority } from '../../../src/config/field-priority-matrix.js';

describe('exchange before the offer document (D202)', () => {
  it.each(['priceRangeMin', 'priceRangeMax', 'lotSize', 'openDate', 'closeDate'])('%s: NSE and BSE outrank the document', (field) => {
    for (const exchange of ['NSE', 'BSE'] as const) {
      expect(getSourcePriority(field, exchange)).toBeLessThan(getSourcePriority(field, 'DRHP'));
    }
  });
});

describe('breaksTimetable', () => {
  const held = { openDate: '2026-09-01', closeDate: '2026-09-03', listingDate: null, segment: 'SME' };
  const none = { openDate: undefined, closeDate: undefined, listingDate: null, segment: 'SME' };
  it('refuses a close date before the held open date', () => {
    expect(breaksTimetable('closeDate', '2026-08-30', held, none, false)).toBe(true);
  });
  it('allows both dates moving together', () => {
    expect(breaksTimetable('openDate', '2026-09-08', held, { ...none, openDate: '2026-09-08', closeDate: '2026-09-10' }, true)).toBe(false);
  });
  it('judges the held close date when the incoming one will not be stored', () => {
    expect(breaksTimetable('openDate', '2026-09-08', held, { ...none, openDate: '2026-09-08', closeDate: '2026-09-10' }, false)).toBe(true);
  });
  it('allows any repair of a timetable that is already impossible', () => {
    expect(breaksTimetable('closeDate', '2026-08-30', { ...held, closeDate: '2026-08-31' }, none, false)).toBe(false);
  });
});

describe('exchangeRevisedItsBand', () => {
  const key = [{ keyType: 'NSE_ISSUE' }];
  const row = { companyName: 'Quillon Tools Limited', cin: null };
  it('needs the exchange own key', () => {
    expect(exchangeRevisedItsBand({ companyName: 'Quillon Tools Ltd' }, row, [{ keyType: 'CG_PAGE_ID' }])).toBe(false);
  });
  it('needs a matching name when no CIN is known on both sides', () => {
    expect(exchangeRevisedItsBand({ companyName: 'Quillon Tools Ltd' }, row, key)).toBe(true);
    expect(exchangeRevisedItsBand({ companyName: 'Marrow Foods Limited' }, row, key)).toBe(false);
  });
});

describe('tentativeDateRefusal', () => {
  const doc = { closeDate: '2026-09-03', basisDate: '2026-09-04' };
  it('accepts an unchanged schedule, a blank allotment date included', () => {
    expect(tentativeDateRefusal(doc, { closeDate: '2026-09-03' })).toBeNull();
  });
  it('refuses a moved or unknown close date and a moved allotment date', () => {
    expect(tentativeDateRefusal(doc, { closeDate: '2026-09-05' })).toMatch(/moved/);
    expect(tentativeDateRefusal(doc, { closeDate: null })).toMatch(/not known/);
    expect(tentativeDateRefusal(doc, { closeDate: '2026-09-03', allotmentDate: '2026-09-07' })).toMatch(/allotment/);
  });
});

describe('an FPO record never passes the proof for an IPO (W1)', () => {
  const key = [{ keyType: 'NSE_ISSUE' }];
  const record = { companyName: 'Quillon Tools Ltd', symbol: 'QUILL', detectedOfferingType: 'FPO' };
  const row = { companyName: 'Quillon Tools Limited', cin: null, symbol: 'QUILL', offeringType: 'IPO' };
  it('by key or by symbol', () => {
    expect(exchangeRevisedItsBand(record, row, key)).toBe(false);
    expect(sameIpoBySymbol(record, row)).toBe(false);
    expect(sameIpoBySymbol({ ...record, detectedOfferingType: 'IPO' }, row)).toBe(true);
  });
  it('still proves a row that is itself an FPO', () => {
    expect(exchangeRevisedItsBand(record, { ...row, offeringType: 'FPO' }, key)).toBe(true);
  });
});

describe('datePairRefused (W2)', () => {
  const held = { openDate: '2026-09-01', closeDate: '2026-09-03', listingDate: null, openSource: 'BSE' as const, closeSource: 'BSE' as const };
  const judge = (incoming: { openDate?: string; closeDate?: string }, over: Partial<Parameters<typeof datePairRefused>[0]> = {}) =>
    datePairRefused({
      source: 'NSE', held, proven: true, incoming: { openDate: undefined, closeDate: undefined, listingDate: null, ...incoming },
      rank: (_field, source) => ['NSE', 'BSE', 'DRHP'].indexOf(source),
      inOrder: (open, close) => String(open) < String(close),
      ...over,
    });
  it('refuses one date from a better source', () => {
    expect(judge({ openDate: '2026-09-02' })).toBe(true);
  });
  it('allows the pair, and one date from the source that gave both', () => {
    expect(judge({ openDate: '2026-09-02', closeDate: '2026-09-04' })).toBe(false);
    expect(judge({ closeDate: '2026-09-04' }, { source: 'BSE' })).toBe(false);
  });
  it('leaves a record that can move neither date to the resolution rules', () => {
    expect(judge({ openDate: '2026-09-02', closeDate: '2026-09-04' }, { proven: false })).toBe(false);
  });
  it('refuses a pair when only one of its dates could move', () => {
    expect(judge({ openDate: '2026-09-02', closeDate: '2026-09-04' }, { held: { ...held, closeSource: 'NSE' }, proven: false })).toBe(true);
  });
  it('does not bind an admin', () => {
    expect(judge({ openDate: '2026-09-02' }, { source: 'ADMIN' })).toBe(false);
  });
});
