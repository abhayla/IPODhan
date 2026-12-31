// implements: E-final-sub-base-difference (OD-319) on real Postgres.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import * as schema from '../../../packages/shared/src/db/schema';
import { makeChittorgarhSmeCategoryDeps, runChittorgarhSmeCategoryFill } from '../../src/services/chittorgarh-sme-category-fill.js';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const DATABASE_URL = process.env.DATABASE_URL;
const pool = createUtcPool({ ...resolveTestPoolTarget(), max: 3 });
const IPO_ID = '00000000-0000-4000-8000-0000000d3190';
const NAME = 'Category Fill Test Ltd';
const URL = 'https://www.chittorgarh.com/ipo/category-fill-test-ipo/9319/';
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []], incr: async () => 1, expire: async () => 1 } as never;
const silent = { info: () => {}, warn: () => {} };

// Alps Digital's closing bid book, with the market maker's shares already left out by the page.
const page = (total: number) => `<script>self.__x("${JSON.stringify([
  { company_name: NAME },
  { address_1: 'Plot 3', email: 'cs@fill.in', website: 'https://www.fill.in/' },
  {
    bid_date: 'Dec 17, 2026 17:55',
    qib_offered: 915600, nii_offered: 686400, rii_offered: 1598400, total_offered: 3200400,
    qib_shares_bid_for: 22633200, nii_shares_bid_for: 23311200, rii_shares_bid_for: 24216000, total_shares_bid_for: total,
  },
]).replace(/"/g, '\\"')}")</script>`;

describe.skipIf(!DATABASE_URL)('Chittorgarh SME category fill on real Postgres', () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const clear = () => db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));
  const run = (html: string) =>
    runChittorgarhSmeCategoryFill({
      ...makeChittorgarhSmeCategoryDeps({ db: db as never, redis: noRedis, fetchHtml: async () => html, logger: silent }),
      pageIsOwn: async () => true,
      today: () => '2026-12-24',
    });
  const rows = () => db.select().from(schema.subscriptions).where(eq(schema.subscriptions.ipoId, IPO_ID));
  const sources = () => db.select().from(schema.fieldSources).where(eq(schema.fieldSources.ipoId, IPO_ID));

  beforeAll(async () => {
    const { rows: r } = await pool.query('select current_database()');
    if (r[0].current_database !== 'ipodhan_test') throw new Error(`Refusing: connected to ${r[0].current_database}`);
    db = drizzle(pool, { schema });
  });
  afterAll(async () => {
    await clear();
    await pool.end();
  });
  beforeEach(async () => {
    await clear();
    await db.insert(schema.ipos).values({
      id: IPO_ID, companyName: NAME, slug: 'od319-category-test', segment: 'SME', offeringType: 'IPO', status: 'CLOSED',
      closeDate: '2026-12-17', listingExchanges: ['NSE'], verifierUrl: URL,
    } as never);
    await db.insert(schema.ipoDetails).values({ ipoId: IPO_ID, marketMakerShares: 244800, dataSource: 'NSE' } as never);
    // The NSE reading: total with the market maker in it, no categories.
    await db.insert(schema.subscriptions).values({
      ipoId: IPO_ID, timestamp: new Date('2026-12-17T11:30:00Z'), totalSubscription: '20.44', sharesOffered: 3445200, totalSharesBid: 70405200, scope: 'NSE_ONLY',
    } as never);
  });

  it('fills the blank categories, keeps the exchange total and records Chittorgarh per cell', async () => {
    const s = await run(page(70160400));
    expect(s.failed).toEqual([]);
    expect(s.filled).toBe(1);
    const [row] = await rows();
    expect(row).toMatchObject({ totalSubscription: '20.44', sharesOffered: 3445200, qibSubscription: '24.72', niiSubscription: '33.96', retailSubscription: '15.15', qibSharesBid: 22633200 });
    const cells = (await sources()).filter((r) => r.source === 'CHITTORGARH');
    expect(cells.map((r) => r.fieldName).sort()).toEqual(['niiSubscription', 'qibSubscription', 'retailSubscription']);
    expect(cells[0].dataLineage).toMatchObject({ method: 'chittorgarh-sme-category', snapshotId: row.id, url: URL });
  });

  it('writes nothing when the page total differs', async () => {
    const s = await run(page(70160400 + 3_000_000).replace('24216000', '27216000'));
    expect(s.filled).toBe(0);
    expect(s.blank[0]).toContain('total differs');
    const [row] = await rows();
    expect(row.qibSubscription).toBeNull();
    expect(await sources()).toEqual([]);
  });

  it('writes nothing on a locked IPO', async () => {
    await db.update(schema.ipos).set({ scraperLocked: true } as never).where(eq(schema.ipos.id, IPO_ID));
    const s = await run(page(70160400));
    expect(s.filled).toBe(0);
    expect(s.blank[0]).toContain('admin lock or hold');
    expect((await rows())[0].qibSubscription).toBeNull();
    expect(await sources()).toEqual([]);
  });

  it('leaves a held category and its share counts alone and fills the rest', async () => {
    await db.insert(schema.fieldProtectionMetadata).values({ ipoId: IPO_ID, tableName: 'subscriptions', fieldName: 'qibSubscription', isProtected: true } as never);
    const s = await run(page(70160400));
    expect(s.filled).toBe(1);
    const [row] = await rows();
    expect(row).toMatchObject({ qibSubscription: null, qibSharesBid: null, niiSubscription: '33.96' });
    expect((await sources()).map((r) => r.fieldName).sort()).toEqual(['niiSubscription', 'retailSubscription']);
  });

  // Requirement 1.17 with the lock rule: Chittorgarh fills blanks up to 30 days after closing, no later.
  it.each([
    ['closed 7 days ago', '2026-12-17', true],
    ['closed 30 days ago', '2026-11-24', true],
    ['closed 31 days ago', '2026-11-23', false],
    ['with no closing date', null, false],
  ])('an SME issue %s is a candidate: %s %s', async (_label, closeDate, expected) => {
    for (const exchange of ['NSE', 'BSE']) {
      await db.update(schema.ipos).set({ closeDate, listingExchanges: [exchange] } as never).where(eq(schema.ipos.id, IPO_ID));
      const deps = makeChittorgarhSmeCategoryDeps({ db: db as never, redis: noRedis, fetchHtml: async () => '', logger: silent });
      const found = (await deps.loadCandidates('2026-12-24')).some((c) => c.ipoId === IPO_ID);
      expect(found, exchange).toBe(expected);
    }
  });
});
