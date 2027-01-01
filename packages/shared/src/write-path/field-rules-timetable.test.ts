import { describe, expect, it } from 'vitest';
import { validateFieldRules, type FieldRuleContext, type IpoFieldInput } from './field-rules';
import type { RegulatoryLimitRow } from './regulatory-limits';

// Requirement 4.3: a date in the right order but outside the SEBI T+3 timetable only flags.
const T3: RegulatoryLimitRow = {
  ruleKey: 'listing_timeline', segment: 'ALL', effectiveFrom: '2023-12-01', effectiveTo: null, verified: true,
  value: { listing_t_plus_working_days: 3, mandatory: true, allotment_basis_t_plus: 1, unblock_and_credit_t_plus: 2 },
  source: 'SEBI circular SEBI/HO/CFD/TPD1/CIR/P/2023/140',
};
const cal = (exchange: string[] = [], settlementOnly: string[] = [], years = [2026, 2027]) =>
  ({ exchange: new Set(exchange), all: new Set([...exchange, ...settlementOnly]), years: new Set(years) });
const ctx = (holidays: FieldRuleContext['holidays'] = cal()): FieldRuleContext => ({ segment: 'MAINBOARD', limits: [T3], today: '2027-01-01', holidays });
// Close Wed 30 Dec 2026: allotment Thu 31, refunds and credit Fri 1 Jan, listing Mon 4 Jan.
const right: IpoFieldInput = { openDate: '2026-12-28', closeDate: '2026-12-30', allotmentDate: '2026-12-31', refundDate: '2027-01-01', creditDate: '2027-01-01', listingDate: '2027-01-04' };
const late = (i: IpoFieldInput, c = ctx()) => validateFieldRules(i, c).filter((x) => x.code.endsWith('_NOT_TN')).map((x) => [x.code, x.severity]);

describe('SEBI T+3 timetable', () => {
  it('a timetable on the limit raises nothing', () => expect(late(right)).toEqual([]));

  it.each([
    ['allotmentDate', '2027-01-01', 'ALLOTMENT_NOT_TN'],
    ['refundDate', '2027-01-04', 'REFUND_NOT_TN'],
    ['creditDate', '2027-01-04', 'CREDIT_NOT_TN'],
    ['listingDate', '2027-01-05', 'LISTING_NOT_TN'],
    ['listingDate', '2027-01-01', 'LISTING_NOT_TN'],
  ] as const)('%s %s flags and never refuses', (field, value, code) => {
    expect(late({ ...right, [field]: value })).toEqual([[code, 'FLAG']]);
  });

  it('a weekday exchange holiday moves every step, so no false notice', () => {
    const shifted = { ...right, allotmentDate: '2027-01-01', refundDate: '2027-01-04', creditDate: '2027-01-04', listingDate: '2027-01-05' };
    expect(late(shifted, ctx(cal(['2026-12-31'])))).toEqual([]);
  });

  it('a settlement holiday allows the later dates and the on-time ones', () => {
    const c = ctx(cal([], ['2026-12-31']));
    expect(late(right, c)).toEqual([]);
    expect(late({ ...right, allotmentDate: '2027-01-01', refundDate: '2027-01-04', creditDate: '2027-01-04', listingDate: '2027-01-05' }, c)).toEqual([]);
  });

  it('a moved closing date with dates that follow it raises nothing', () => {
    expect(late({ openDate: '2026-12-28', closeDate: '2027-01-04', allotmentDate: '2027-01-05', refundDate: '2027-01-06', creditDate: '2027-01-06', listingDate: '2027-01-07' })).toEqual([]);
  });

  it('a year missing from the holiday list judges nothing', () => {
    expect(late({ ...right, allotmentDate: '2027-01-05' }, ctx(cal([], [], [2026])))).toEqual([]);
  });
});
