/**
 * Merge group 22: every value its readers can now read is saved by the real filing write path and read back.
 * PR 2196's objects were lost at `upsertIPO`; this guards the other readers against the same loss.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '@ipodhan/shared/db';
import * as schema from '../../../packages/shared/src/db/schema';
import { buildFilingPersistDeps } from '../../src/services/filing-persist-deps.js';
import { persistFilingExtraction } from '../../src/services/filing-persister.js';
import { shareFactSwitches } from '../../src/services/filing-share-facts.js';
import { textFactSwitches } from '../../src/services/filing-text-facts.js';

const DATABASE_URL = process.env.DATABASE_URL;
const ID = '00000000-0000-4000-8000-0000000022aa';

const num = (value: number) => ({ value, page: 10, quote: `printed ${value}`, check: { passed: true } });
const list = (value: unknown[]) => ({ value, page: 10, check: { passed: true } });

const PROSPECTUS = {
  unit: 'MILLION',
  fiscal_years: [2026, 2025],
  fields: {
    eps_basic_by_fy: num({ '2026': 12.34, '2025': 10.11 } as never),
    eps_diluted_by_fy: num({ '2026': 12.01, '2025': 9.87 } as never),
    total_offer_shares_at_cap: num(15_000_000),
    ofs_shares: num(5_000_000),
    net_worth_by_fy: num({ '2026': 900, '2025': 700 } as never),
    ronw_by_fy: num({ '2026': 21.5, '2025': 19.25 } as never),
    pat_by_fy: num({ '2026': 193.5, '2025': 134.75 } as never),
    shares_pre_issue: num(30_000_000),
    shares_post_issue: num(40_000_000),
    offer_shares_total: num(15_000_000),
    offer_shares_fresh: num(10_000_000),
    offer_shares_ofs: num(5_000_000),
    market_maker_shares: num(750_000),
    rsv_qib: num(7_000_000),
    rsv_nii: num(2_000_000),
    rsv_retail: num(5_250_000),
    selling_shareholders: list([
      { name: 'Asha Verma', holderType: 'PROMOTER', sharesOffered: 3_000_000, quote: 'Asha Verma 3,000,000', page: 10 },
      { name: 'Ravi Verma', holderType: 'PROMOTER', sharesOffered: 2_000_000, quote: 'Ravi Verma 2,000,000', page: 10 },
    ]),
    competitive_strengths: list([
      { text: 'Integrated manufacturing operations at one site. We make our own tape.', quote: 'Integrated manufacturing operations at one site. We make our own tape.', page: 10 },
      { text: 'Diversified product portfolio across segments. We sell many products.', quote: 'Diversified product portfolio across segments. We sell many products.', page: 10 },
    ]),
    risk_factors: list([
      { heading: 'We depend on a few customers for most of our revenue.', body: 'Loss of one would hurt revenue.' },
      { heading: 'Our plant is in one district.', body: 'A local disruption would stop production.' },
    ]),
  },
} as never;

describe.skipIf(!DATABASE_URL)('group 22 reader fields: save and read back', () => {
  let summary: Awaited<ReturnType<typeof persistFilingExtraction>>;
  // ipos rows are cached; a stale cached segment would refuse the SME-only market maker.
  const clear = () => db.delete(schema.ipos).where(eq(schema.ipos.id, ID));

  beforeAll(async () => {
    await clear();
    await db.insert(schema.ipos).values({
      id: ID,
      companyName: 'Group Twenty Two Fixture Ltd.',
      slug: 'group-twenty-two-fixture-ltd',
      segment: 'SME',
      category: 'SME',
      offeringType: 'IPO',
      status: 'UPCOMING',
    } as never);
    // Every switch on: this proves the save path of each field, not which slot turns it on.
    const built = buildFilingPersistDeps();
    const allOn = <T extends object>(s: T) => Object.fromEntries(Object.keys(s).map((k) => [k, true])) as T;
    const deps = { ...built, secondSiteFetch: undefined, shareFactSwitches: allOn(shareFactSwitches()), textFactSwitches: allOn(textFactSwitches()) };
    summary = await persistFilingExtraction(ID, PROSPECTUS, { docType: 'PROSPECTUS', apply: true }, deps);
  });
  afterAll(clear);

  it('refuses none of the values', () => {
    expect(summary.skipped_failed_check).toEqual([]);
  });

  it('saves basic EPS and the ratios (PRs 2198 and 2203)', async () => {
    const rows = await db.select().from(schema.financialStatements).where(eq(schema.financialStatements.ipoId, ID));
    const fy26 = rows.find((r) => r.fiscalYear === 2026)!;
    expect(Number(fy26.epsBasic)).toBe(12.34);
    expect(Number(fy26.netWorth)).toBe(900);
    expect(Number(fy26.epsDiluted)).toBe(12.01);
    const [fd] = await db.select().from(schema.financialData).where(eq(schema.financialData.ipoId, ID));
    expect(Number(fd.ronw)).toBe(21.5);
  });

  it('saves the share counts, category counts and sellers (PR 2212)', async () => {
    const [d] = await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, ID));
    expect(Number(d.sharesPreIssue)).toBe(30_000_000);
    expect(Number(d.sharesPostIssue)).toBe(40_000_000);
    expect(Number(d.marketMakerShares)).toBe(750_000);
    const sellers = await db.select().from(schema.ipoSellingShareholders).where(eq(schema.ipoSellingShareholders.ipoId, ID));
    expect(sellers.map((s) => Number(s.sharesOffered)).sort()).toEqual([2_000_000, 3_000_000]);
    const reservation = await db.select().from(schema.ipoReservation).where(eq(schema.ipoReservation.ipoId, ID));
    expect(reservation.map((r) => r.category).sort()).toEqual(['MARKET_MAKER', 'NII', 'QIB', 'RETAIL']);
  });

  it('saves the offer share split (PRs 2204 and 2212)', async () => {
    const [v] = await db.select().from(schema.ipoValuation).where(eq(schema.ipoValuation.ipoId, ID));
    expect(Number(v.totalSharesAtCap)).toBe(15_000_000);
    expect(Number(v.ofsShares)).toBe(5_000_000);
  });

  it('saves the strengths and the risk factors (PRs 2196 and 2195)', async () => {
    const [d] = await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, ID));
    expect(d.competitiveStrengths).toHaveLength(2);
    const risks = await db.select().from(schema.ipoRiskFactors).where(eq(schema.ipoRiskFactors.ipoId, ID));
    expect(risks).toHaveLength(2);
  });
});
