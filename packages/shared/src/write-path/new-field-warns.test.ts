import { beforeEach, describe, expect, it } from 'vitest';
import { checkFieldCell } from './field-cell';
import { newFieldContext } from './new-field-checks';
import { gateNewFields } from './new-field-gate';
import { gateNewFieldWrite, NEW_FIELD_ENFORCE_FLAG } from './new-field-write';
import { getShadowCounters, resetShadowCounters } from './write-gate';

const ON = { [NEW_FIELD_ENFORCE_FLAG]: 'enforce' };

describe('W5: an unstated share part is not zero shares', () => {
  // A fresh-only SME issue (Conceptia): the offer states no offer for sale.
  const context = newFieldContext({ issue_size_shares: { total: 2601600, fresh: 2601600, ofs: null }, shares_pre_issue: 7200000 });

  it('leaves the unstated part out of the context', () => {
    expect(context.ofsShares).toBeNull();
    expect(newFieldContext({ issue_size_shares: { total: 2601600, fresh: null, ofs: '' } }).freshShares).toBeNull();
  });

  it('refuses neither a seller list nor the post-issue count for it', () => {
    const r = gateNewFieldWrite({
      door: 't', source: 'RHP', env: ON, context,
      values: { sellingShareholders: [{ name: 'Anil Kumar', sharesOffered: 100000 }] },
    });
    expect(r.refused).toEqual([]);
    const post = gateNewFieldWrite({ door: 't', source: 'RHP', env: ON, context: newFieldContext({ issue_size_shares: { total: 2601600, fresh: null }, shares_pre_issue: 7200000 }), values: { sharesPostIssue: 9801600 } });
    expect(post.refused).toEqual([]);
  });
});

describe('W6: a loss printed in brackets with a percent sign', () => {
  it.each(['RoNW (12.50%)', 'RoNW (12.50 %)', 'RoNW (12.50)%'])('is accepted from "%s"', (quote) => {
    expect(checkFieldCell('ronw', { status: 'STATED', value: -12.5, quote, page: 4 })).toBeNull();
  });
  it('never reads a bracketed figure as a profit of another value', () => {
    expect(checkFieldCell('ronw', { status: 'STATED', value: -2.5, quote: 'RoNW (12.50%)', page: 4 })?.code).toBe('VALUE_NOT_IN_QUOTE');
  });
});

describe('W7: one date error is one finding', () => {
  beforeEach(() => resetShadowCounters());
  const context = { closeDate: '2026-12-09', allotmentDate: '2026-12-11' };

  it('the document gate counts a refund date before allotment once', () => {
    const r = gateNewFields({
      door: 't.gate', source: 'ADVERT', context, today: '2026-12-20',
      cells: { refund_date: { status: 'STATED', value: '2026-12-10', quote: 'Initiation of refunds: December 10, 2026', page: 2 } },
    });
    expect(r.refund_date.issues).toHaveLength(1);
    expect(Object.values(getShadowCounters()['t.gate|ADVERT'].contractByField)).toEqual([1]);
  });

  it('the writer door counts it once too', () => {
    const r = gateNewFieldWrite({ door: 't.write', source: 'NSE', env: ON, context, values: { initiationOfRefundsDate: '2026-12-10' } });
    expect(r.findings).toHaveLength(1);
  });
});

describe('strengths are stored as strings', () => {
  it('passes the list a document writer hands over', () => {
    const r = gateNewFieldWrite({ door: 't', source: 'RHP', env: ON, values: { competitiveStrengths: ['Long relationships with our key customers.'] } });
    expect(r.findings).toEqual([]);
  });
});

describe('D56 issue size in shares against the stored rupee size (accuracy documents)', () => {
  const check = (total: number, priceMax: number, issueSizeInr: number, lotSize: number) =>
    gateNewFieldWrite({ door: 't', source: 'RHP', env: ON, context: { priceMax, issueSizeInr, lotSize }, values: { issueSizeShares: { total } } }).refused;

  it('accepts a count whose size is within one lot', () => {
    expect(check(5_833_200, 120, 700_000_000, 1200)).toEqual([]);
  });

  // R-GROUP9-1 W1: these counts are right, but their stored size is more than a lot away (rounding or an
  // employee discount). Shown blank rather than allowing a percentage gap that passes a wrong count.
  it.each([
    // RHP cover count, upper band, stored issue size, lot.
    ['Appl Containers: the stored size is rounded to the lakh', 3745000, 819, 3067200000, 18],
    ['NSE: an employee discount puts the size below shares x cap', 126436650, 1785, 225627100000, 8],
    ['Jio Platforms: the same', 270000000, 1119, 301876500000, 12],
    ['Apar Advertisers: the stored size is above shares x cap by 0.3%', 2499200, 75, 188000000, 1600],
    ['a wrong count 0.4% off on a large issue', 126_942_397, 1785, 225627100000, 8],
  ])('refuses %s', (_why, total, priceMax, size, lot) => {
    expect(check(total, priceMax, size, lot)).toEqual(['issueSizeShares']);
  });

  it.each([
    ['the Appl Containers draft count, replaced before pricing', 3810000, 819, 3067200000, 18],
    ['the NSE draft count, cut before pricing', 148905525, 1785, 225627100000, 8],
    ['the Mehta Hitech draft count, raised before pricing', 6200000, 240, 1532400000, 60],
    ['a count with a digit dropped', 374500, 819, 3067200000, 18],
  ])('refuses %s', (_why, total, priceMax, size, lot) => {
    expect(check(total, priceMax, size, lot)).toEqual(['issueSizeShares']);
  });
});

describe('a count the PDF text runs into the word after it (Augmont prospectus, page 78)', () => {
  const quote = 'Employee Reservation Portion(7)(8) 50,761equity shares* of face value 5 each, aggregating to';
  it('is in its quote', () => {
    expect(checkFieldCell('reservation_shares', { status: 'STATED', value: 50761, quote, page: 78 })).toBeNull();
  });
  it('is still not matched by a part of it', () => {
    expect(checkFieldCell('reservation_shares', { status: 'STATED', value: 5076, quote, page: 78 })?.code).toBe('VALUE_NOT_IN_QUOTE');
  });
});
