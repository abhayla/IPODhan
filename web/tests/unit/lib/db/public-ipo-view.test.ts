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
    expect(ipo.anchorInvestor.lockIn50PercentDate).toBe('2027-01-15');
    expect(ipo.anchorInvestor.lockInRemainingDate).toBe('2027-03-16');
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
