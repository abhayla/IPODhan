/**
 * What a reader gets for one IPO, proven through the real repository read on rows as production
 * served them on 23 Dec 2026 (the cache is primed, so no database is needed).
 */
import { describe, it, expect } from 'vitest';
import { IPORepository } from '@/lib/repositories/ipo-repository';
import { PUBLIC_IPO_COLUMNS } from '@/lib/db/public-ipo-columns';

function repoServing(row: Record<string, unknown>) {
  const redis = { get: async () => JSON.stringify(row), set: async () => 'OK', del: async () => 1 };
  return new IPORepository({} as never, redis as never);
}

const anchor = {
  bidDate: '2026-12-10',
  lockIn50PercentDate: '2027-01-09',
  lockInRemainingDate: '2027-03-10',
};
const atomberg = {
  slug: 'atomberg-technologies-ltd',
  openDate: '2026-12-11',
  allotmentDate: '2026-12-16',
  offeringType: 'IPO',
  verifierUrl: 'https://www.chittorgarh.com/ipo/atomberg-technologies-ipo/3227/',
  historicalDataSource: 'Chittorgarh',
  anchorInvestor: anchor,
  ipoDetails: { dataSource: 'CHITTORGARH', companyAddress: 'Chanderiya, Distt. Chittorgarh' },
  peerCompanies: [{ companyName: 'Peer', dataSource: 'CHITTORGARH' }],
  documents: [
    { title: 'RHP — Anubhav Plast Ltd. (Chittorgarh)', url: 'https://www.chittorgarh.net/reports/ipo_notes/anubhav-plast-rhp.pdf' },
    { title: 'RHP — Atomberg (Chittorgarh)', url: 'https://nsearchives.nseindia.com/content/ipo/RHP_ATOMBERG.zip' },
  ],
};

describe('public IPO read', () => {
  const read = async (patch: Record<string, unknown> = {}) =>
    (await repoServing({ ...atomberg, ...patch }).findBySlug('atomberg-technologies-ltd')) as any;

  it('counts anchor lock-in from the allotment date, not the bid date', async () => {
    const ipo = await read();
    expect(ipo.anchorInvestor.lockIn50PercentDate).toBe('2027-01-14');
    expect(ipo.anchorInvestor.lockInRemainingDate).toBe('2027-03-15');
  });

  // The exchange counts the allotment day as day 1. BSE lock-in annexures of the listing notices
  // 20250825-56 (Patel Retail) and 20251209-62 (Aequs).
  it.each([
    ['2025-08-22', '2025-09-20', '2025-11-19'],
    ['2025-12-08', '2026-01-06', '2026-03-07'],
  ])('allotment %s locks in up to %s and %s, as the BSE notice prints', async (allotmentDate, half, rest) => {
    const ipo = await read({ openDate: allotmentDate, allotmentDate });
    expect(ipo.anchorInvestor.lockIn50PercentDate).toBe(half);
    expect(ipo.anchorInvestor.lockInRemainingDate).toBe(rest);
  });

  it('leaves both dates blank while the allotment date is unknown', async () => {
    const ipo = await read({ allotmentDate: null });
    expect(ipo.anchorInvestor.lockIn50PercentDate).toBeNull();
    expect(ipo.anchorInvestor.lockInRemainingDate).toBeNull();
  });

  it('gives no dates to an issue older than the 30/90 rule (1 April 2022)', async () => {
    const ipo = await read({ openDate: '2021-11-08', allotmentDate: '2021-11-15' });
    expect(ipo.anchorInvestor.lockIn50PercentDate).toBeNull();
    expect(ipo.anchorInvestor.lockInSplitApplies).toBe(false);
  });

  it('never names the verifier website', async () => {
    const ipo = await read();
    const { ipoDetails, ...rest } = ipo;
    expect(JSON.stringify(rest)).not.toMatch(/chittorgarh/i);
    expect(ipo).not.toHaveProperty('verifierUrl');
    expect(ipoDetails).not.toHaveProperty('dataSource');
    // the city of Chittorgarh in a company address is a real address, not the website
    expect(ipoDetails.companyAddress).toContain('Chittorgarh');
    expect(ipo.documents).toEqual([
      { title: 'RHP — Atomberg', url: 'https://nsearchives.nseindia.com/content/ipo/RHP_ATOMBERG.zip' },
    ]);
  });

  it('does not select the verifier columns for any list', () => {
    expect(Object.keys(PUBLIC_IPO_COLUMNS)).not.toContain('verifierUrl');
    expect(Object.keys(PUBLIC_IPO_COLUMNS)).not.toContain('historicalDataSource');
  });
});

// Fibe: the letter allots 2,37,04,912 shares for Rs 4,24,31,79,248 (Rs 179); the stored row was read
// ten times too low and showed Rs 42.43 Cr.
describe('anchor amount against shares and price band', () => {
  const fibe = {
    slug: 'social-worth-technologies-ltd',
    openDate: '2026-12-10',
    allotmentDate: '2026-12-15',
    offeringType: 'IPO',
    priceRangeMin: 170,
    priceRangeMax: 179,
    anchorInvestor: {
      ...anchor,
      totalSharesOffered: 23704912,
      totalAmountRaised: '42.43',
      investorList: [{ name: 'BLACKROCK GLOBAL FUNDS', type: 'FII', shares: 1930082, amount: 3.45484678, percentOfIssue: 8.14 }],
    },
  };
  const read = async (row: Record<string, unknown>) =>
    (await repoServing(row).findBySlug(row.slug as string)) as unknown as { anchorInvestor: Record<string, any> };

  it('withholds an amount that shares x price band cannot give, on every row too', async () => {
    const out = await read(fibe);
    expect(out.anchorInvestor.totalAmountRaised).toBeNull();
    expect(out.anchorInvestor.amountWithheld).toBe(true);
    expect(out.anchorInvestor.investorList[0].amount).toBeNull();
    expect(out.anchorInvestor.totalSharesOffered).toBe(23704912);
    expect(out.anchorInvestor.investorList[0].shares).toBe(1930082);
  });

  it('still withholds investor amounts when only the total was corrected', async () => {
    const out = await read({ ...fibe, anchorInvestor: { ...fibe.anchorInvestor, totalAmountRaised: '424.32' } });
    expect(out.anchorInvestor.totalAmountRaised).toBe('424.32');
    expect(out.anchorInvestor.amountWithheld).toBeUndefined();
    expect(out.anchorInvestor.investorList[0].amount).toBeNull();
  });

  it('keeps the right amount, an amount inside the band after rounding, and one with no band to judge it', async () => {
    for (const [over, amount] of [
      [{}, '424.32'],
      [{}, '402.98'], // at the floor price
      [{ priceRangeMin: null, priceRangeMax: null }, '42.43'],
    ] as const) {
      const investorList = [{ name: 'BLACKROCK GLOBAL FUNDS', type: 'FII', shares: 1930082, amount: 34.5484678, percentOfIssue: 8.14 }];
      const out = await read({ ...fibe, ...over, anchorInvestor: { ...fibe.anchorInvestor, totalAmountRaised: amount, investorList } });
      expect(out.anchorInvestor.totalAmountRaised).toBe(amount);
      expect(out.anchorInvestor.amountWithheld).toBeUndefined();
      expect(out.anchorInvestor.investorList[0].amount).toBe(34.5484678);
    }
  });
});
