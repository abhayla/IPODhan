import { describe, expect, it } from 'vitest';
import { groupBlankReasons } from '@/lib/ipo-detail/blank-reason';
import { noEmployeePortionByExchange } from '@/lib/services/blank-reasons-read';

const reading = (extra: Record<string, unknown> = {}) => ({
  qibSharesOffered: 500, niiSharesOffered: 150, retailSharesOffered: 350, sharesOffered: 1000,
  employeeSharesOffered: null, employeeSubscription: null, ...extra,
});

describe('noEmployeePortionByExchange', () => {
  it('is proven when the three categories add up to everything offered', () => {
    expect(noEmployeePortionByExchange([reading()])).toBe(true);
  });

  it('is not proven with an employee figure, a short sum, a missing count or no reading', () => {
    for (const rows of [
      [],
      [reading({ employeeSharesOffered: 10, sharesOffered: 1010 })],
      [reading({ employeeSubscription: '0.40' })],
      [reading({ sharesOffered: 1010 })],
      [reading({ retailSharesOffered: null, sharesOffered: 650 })],
      [reading({ sharesOffered: null })],
      [reading(), reading({ employeeSharesOffered: 10, sharesOffered: 1010 })],
    ]) {
      expect(noEmployeePortionByExchange(rows)).toBe(false);
    }
  });

  it('says why the discount does not apply', () => {
    const groups = groupBlankReasons({ 'ipo_details.employeeDiscount': 'NOT_APPLICABLE' }, new Set());
    expect(groups[0].labels).toEqual(['Employee discount (no shares are set aside for employees)']);
  });
});
