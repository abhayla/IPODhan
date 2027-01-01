import { describe, expect, it } from 'vitest';
import { timetableItems } from '@/lib/admin/queue/timetable-flags';

const limits = [{
  ruleKey: 'listing_timeline', segment: 'ALL' as const, effectiveFrom: '2023-12-01', effectiveTo: null, verified: true,
  value: { listing_t_plus_working_days: 3, mandatory: true, allotment_basis_t_plus: 1, unblock_and_credit_t_plus: 2 },
  source: 'SEBI circular',
}];
const holidays = [{ date: '2026-01-26', type: 'TRADING' }, { date: '2027-01-26', type: 'TRADING' }];
const row = {
  id: 'i1', slug: 'abc-ltd', companyName: 'ABC Ltd', offeringType: 'IPO', segment: 'SME', status: 'CLOSED',
  openDate: '2026-12-28', closeDate: '2026-12-30', allotmentDate: '2027-01-05', listingDate: '2027-01-08',
};
const details = new Map([['i1', { initiationOfRefundsDate: '2027-01-01', creditOfSharesDate: '2027-01-06' }]]);
const run = (r: Record<string, unknown> = row) => timetableItems([r], details, limits, holidays, '2027-01-01');

describe('admin queue: dates outside the SEBI timetable', () => {
  it('lists one flagged item per late field, on its own table', () => {
    expect(run().map((i) => [i.tableName, i.fieldName, i.kind, i.storedValue]).sort((a, b) => String(a[1]).localeCompare(String(b[1])))).toEqual([
      ['ipos', 'allotmentDate', 'flagged', '2027-01-05'],
      ['ipo_details', 'creditOfSharesDate', 'flagged', '2027-01-06'],
      ['ipos', 'listingDate', 'flagged', '2027-01-08'],
    ]);
  });
  it.each([
    ['closed more than 7 days ago', { ...row, status: 'LISTED', closeDate: '2026-12-01' }],
    ['a rights issue', { ...row, offeringType: 'RIGHTS' }],
    ['a withdrawn IPO', { ...row, status: 'WITHDRAWN' }],
  ])('lists nothing for %s', (_n, r) => expect(run(r)).toEqual([]));
});
