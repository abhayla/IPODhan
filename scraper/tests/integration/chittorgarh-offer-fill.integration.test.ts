// implements: E-fill-offer-fields, E-fill-subscription-closed (D94 / OD-296, OD-268) on real Postgres.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import * as schema from '../../../packages/shared/src/db/schema';
import { makeChittorgarhOfferFillDeps, runChittorgarhOfferFill } from '../../src/services/chittorgarh-offer-fill.js';
import { filterPatchUnderHold } from '../../../packages/shared/src/services/field-hold';
import { sweepIntermediaryWebsites } from '../../src/services/company-website-sweep.js';
import { markReading } from '../../src/services/final-subscription-marks.js';
import { createSubscriptionSnapshot, SUBSCRIPTION_COMPUTED_METHOD } from '../../src/services/data-persister.js';
import { SubscriptionRepository } from '../../../packages/shared/src/repositories/subscription-repository';
import { FieldSourcesRepository } from '../../../packages/shared/src/repositories/field-sources-repository';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const DATABASE_URL = process.env.DATABASE_URL;
const pool = createUtcPool({ ...resolveTestPoolTarget(), max: 3 });
const IPO_ID = '00000000-0000-4000-8000-0000000d9401';
const NAME = 'Offer Fill Test Ltd';
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], incr: async () => 1, expire: async () => 1 } as never;
const silent = { info: () => {}, warn: () => {} };

const HTML = `<script>self.__x("${JSON.stringify([
  { company_name: NAME },
  { address_1: 'Plot 3', email: 'cs@offerfill.in', website: 'https://www.offerfill.in/' },
  {
    promoters: '<p>Asha Mehta, Ravi Mehta</p>', discount_employee: '22.00', issue_price_upper: 240, bid_date: 'Dec 10, 2026 17:53',
    qib_offered: 300, nii_offered: 200, rii_offered: 500, total_offered: 1000,
    qib_shares_bid_for: 600, nii_shares_bid_for: 200, rii_shares_bid_for: 260, total_shares_bid_for: 1060,
  },
]).replace(/"/g, '\\"')}")</script>`;

describe.skipIf(!DATABASE_URL)('Chittorgarh offer fill on real Postgres', () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const clear = () => db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));
  const run = (html = HTML) =>
    runChittorgarhOfferFill({
      ...makeChittorgarhOfferFillDeps({ db: db as never, redis: noRedis, fetchHtml: async () => html, logger: silent }),
      pageIsOwn: async () => true,
      today: () => '2026-12-24',
      loadCandidates: async () => [{ ipoId: IPO_ID, slug: 'd94-offer-test', companyName: NAME, verifierUrl: 'https://www.chittorgarh.com/ipo/x-ipo/1/', status: 'CLOSED', closeDate: '2026-12-10' }],
    });
  const details = async () => (await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, IPO_ID)))[0];
  const promoters = async () => (await db.select().from(schema.promoters).where(eq(schema.promoters.ipoId, IPO_ID))).map((p) => p.name).sort();
  const subs = () => db.select().from(schema.subscriptions).where(eq(schema.subscriptions.ipoId, IPO_ID));

  beforeAll(async () => {
    const { rows } = await pool.query('select current_database()');
    if (rows[0].current_database !== 'ipodhan_test') throw new Error(`Refusing: connected to ${rows[0].current_database}`);
    db = drizzle(pool, { schema });
  });
  afterAll(async () => {
    await clear();
    await pool.end();
  });
  beforeEach(async () => {
    await clear();
    await db.insert(schema.ipos).values({
      id: IPO_ID, companyName: NAME, slug: 'd94-offer-test', segment: 'SME', offeringType: 'IPO', status: 'CLOSED',
      closeDate: '2026-12-10', priceRangeMax: 240, listingExchanges: ['NSE'],
    } as never);
  });

  it('fills blanks with their source and writes the closing bid book', async () => {
    const s = await run();
    expect(s.failed).toEqual([]);
    expect(Number((await details()).employeeDiscount)).toBe(22);
    expect(await promoters()).toEqual([]); // D103: promoter names are not filled
    const [row] = await subs();
    expect(row).toMatchObject({ totalSubscription: '1.06', sharesOffered: 1000, totalSharesBid: 1060, scope: null });
    const sources = await db.select().from(schema.fieldSources).where(eq(schema.fieldSources.ipoId, IPO_ID));
    expect(sources.filter((r) => r.source === 'CHITTORGARH').map((r) => r.fieldName).sort()).toEqual(
      expect.arrayContaining(['employeeDiscount', 'totalSubscription'])
    );
  });

  it('keeps the share cost a document read for a held name (review B2)', async () => {
    await db.insert(schema.promoters).values({ ipoId: IPO_ID, name: 'Asha Mehta', normalizedName: 'asha mehta', waca: '12.50', sharesHeld: 900 } as never);
    await run();
    const rows = await db.select().from(schema.promoters).where(eq(schema.promoters.ipoId, IPO_ID));
    expect(rows.map((r) => [r.name, r.waca, r.sharesHeld]).sort()).toEqual([['Asha Mehta', '12.50', 900]]);
  });

  it('a replacement is the reading the page shows even when the stored one is later (review B1)', async () => {
    await db.insert(schema.subscriptions).values({ ipoId: IPO_ID, timestamp: new Date('2026-12-12T10:00:00Z'), totalSubscription: '0.80' } as never);
    // A Redis that keeps values: the read before the write must not answer the read after it.
    const kept = new Map<string, string>();
    const redis = {
      get: async (k: string) => kept.get(k) ?? null,
      set: async (k: string, v: string) => void kept.set(k, v),
      setex: async (k: string, _s: number, v: string) => void kept.set(k, v),
      del: async (...ks: string[]) => ks.filter((k) => kept.delete(k)).length,
      keys: async (p: string) => [...kept.keys()].filter((k) => k.startsWith(p.replace(/\*$/, ''))),
      incr: async () => 1,
      expire: async () => 1,
    } as never;
    const repo = new SubscriptionRepository(db as never, redis);
    const before = await repo.findLatest(IPO_ID, { scope: 'ALL' });
    const id = await createSubscriptionSnapshot(
      repo, IPO_ID,
      { ipoCompanyName: NAME, totalSubscription: 1.06, timestamp: '2026-12-10T12:23:00.000Z' } as never,
      { source: 'CHITTORGARH', redis, replacesEarlyReading: true },
    );
    expect(before?.id).not.toBe(id);
    expect((await repo.findShown(IPO_ID))?.id).toBe(id);
    expect((await repo.findLatest(IPO_ID, { scope: 'ALL' }))?.id).toBe(id);
  });

  it('does not write a discount a document check refused (R-PR2171 W1)', async () => {
    await db.insert(schema.fieldExtractionFailures).values({
      ipoId: IPO_ID, tableName: 'ipo_details', fieldName: 'employeeDiscount', ruleId: 'DOC_CHECK:test',
      rankAttempted: 'DRHP', extractedValue: '22', cause: 'RHP: refused in test',
    } as never);
    await run();
    expect((await details())?.employeeDiscount ?? null).toBeNull();
  });

  it('writes nothing when the stored promoters changed after the read (R-PR2171 W1)', async () => {
    const deps = makeChittorgarhOfferFillDeps({ db: db as never, redis: noRedis, fetchHtml: async () => HTML, logger: silent });
    const stored = await deps.loadOffer(IPO_ID);
    await db.insert(schema.promoters).values({ ipoId: IPO_ID, name: 'Written Meanwhile', normalizedName: 'written meanwhile' } as never);
    const c = { ipoId: IPO_ID, slug: 'd94-offer-test', companyName: NAME, verifierUrl: 'https://www.chittorgarh.com/ipo/x-ipo/1/', status: 'CLOSED', closeDate: '2026-12-10' };
    expect(await deps.writeOffer(c, { employeeDiscount: 22, promoters: ['Asha Mehta'] }, new Date(), stored.snapshot)).toBeNull();
    expect(await promoters()).toEqual(['Written Meanwhile']);
    expect((await details())?.employeeDiscount ?? null).toBeNull();
  });

  it('adds no promoter name beside an empty list, whatever the page lists (D103)', async () => {
    await run();
    await run(HTML.replace('Asha Mehta, Ravi Mehta', 'Asha Mehta, Neel Mehta'));
    expect(await promoters()).toEqual([]);
  });

  it('calls no reading Final from Chittorgarh agreement on the close day (R-PR2171 W2)', async () => {
    await db.insert(schema.subscriptions).values({ ipoId: IPO_ID, timestamp: new Date('2026-12-10T13:45:00Z'), totalSubscription: '1.06', scope: 'NSE_ONLY' } as never);
    const deps = makeChittorgarhOfferFillDeps({ db: db as never, redis: noRedis, fetchHtml: async () => HTML, logger: silent });
    const c = { ipoId: IPO_ID, slug: 'd94-offer-test', companyName: NAME, verifierUrl: 'https://www.chittorgarh.com/ipo/x-ipo/1/', status: 'CLOSED', closeDate: '2026-12-10' };
    const reading = { ipoCompanyName: NAME, totalSubscription: 1.06, timestamp: '2026-12-10T12:23:00.000Z' } as never;
    const issue = { reservation: [], marketMakerShares: null } as never;
    expect(await deps.confirmSubscription!(c, reading, issue, new Date('2026-12-10T15:00:00Z'))).toBe(false);
    expect(await deps.confirmSubscription!(c, reading, issue, new Date('2026-12-11T03:00:00Z'))).toBe(true);
  });

  // Oswal Cables, 30 Dec 2026: the 18:03 reading, Chittorgarh's 17:54 table, NSE's last answer at 19:00.
  it.each([
    ['18:03 reading', '2026-12-10T12:33:00Z', false],
    ['19:00 reading', '2026-12-10T13:30:00Z', true],
    ['reading of a later day', '2026-12-11T01:00:00Z', true],
  ])('confirms only a reading the exchange timed 19:00 IST or later: %s (E-final-pass-gaps-30dec)', async (_n, at, confirmed) => {
    await db.insert(schema.subscriptions).values({ ipoId: IPO_ID, timestamp: new Date(at), totalSubscription: '1.06', scope: 'NSE_ONLY' } as never);
    const deps = makeChittorgarhOfferFillDeps({ db: db as never, redis: noRedis, fetchHtml: async () => HTML, logger: silent });
    const c = { ipoId: IPO_ID, slug: 'd94-offer-test', companyName: NAME, verifierUrl: 'https://www.chittorgarh.com/ipo/x-ipo/1/', status: 'CLOSED', closeDate: '2026-12-10' };
    const reading = { ipoCompanyName: NAME, totalSubscription: 1.06, timestamp: '2026-12-10T12:23:00.000Z' } as never;
    expect(await deps.confirmSubscription!(c, reading, { reservation: [], marketMakerShares: null } as never, new Date('2026-12-11T03:00:00Z'))).toBe(confirmed);
  });

  it('never confirms a reading the exchange gave no time for, however late it was stored (E-final-pass-gaps-30dec)', async () => {
    const [{ id }] = await db.insert(schema.subscriptions).values({ ipoId: IPO_ID, timestamp: new Date('2026-12-11T01:00:00Z'), totalSubscription: '1.06', scope: 'NSE_ONLY' } as never).returning();
    await markReading(marks(), IPO_ID, 'NSE', id, '2026-12-11T01:00:00.000Z', true);
    const deps = makeChittorgarhOfferFillDeps({ db: db as never, redis: noRedis, fetchHtml: async () => HTML, logger: silent });
    const c = { ipoId: IPO_ID, slug: 'd94-offer-test', companyName: NAME, verifierUrl: 'https://www.chittorgarh.com/ipo/x-ipo/1/', status: 'CLOSED', closeDate: '2026-12-10' };
    const reading = { ipoCompanyName: NAME, totalSubscription: 1.06, timestamp: '2026-12-10T12:23:00.000Z' } as never;
    expect(await deps.confirmSubscription!(c, reading, { reservation: [], marketMakerShares: null } as never, new Date('2026-12-11T03:00:00Z'))).toBe(false);
  });

  const exchangeReading = (totalSubscription: number) => ({
    ipoCompanyName: NAME, totalSubscription, totalSharesBid: Math.round(totalSubscription * 1000), sharesOffered: 1000,
    timestamp: '2026-12-10T11:30:00.000Z',
  });
  const marks = () => new FieldSourcesRepository(db as never, noRedis);
  // As the final pass writes: the reading it stores is the one the page shows.
  const exchange = (source: 'NSE' | 'BSE', total: number) =>
    createSubscriptionSnapshot(new SubscriptionRepository(db as never, noRedis), IPO_ID, exchangeReading(total) as never, { source, mustBeShown: true, fieldSources: marks() });

  it.each([
    ['BSE SME', 'BSE', 'SME', ['BSE']],
    ['NSE SME', 'NSE', 'SME', ['NSE']],
    ['BSE only', 'BSE', 'MAINBOARD', ['BSE']],
  ] as const)('%s: a lower exchange figure replaces the Chittorgarh fill', async (_n, source, segment, listingExchanges) => {
    await db.update(schema.ipos).set({ segment, listingExchanges: [...listingExchanges] } as never).where(eq(schema.ipos.id, IPO_ID));
    await run();
    const repo = new SubscriptionRepository(db as never, noRedis);
    expect((await repo.findShown(IPO_ID))?.totalSubscription).toBe('1.06');
    expect(await exchange(source, 0.9)).not.toBeNull();
    expect((await repo.findShown(IPO_ID))?.totalSubscription).toBe('0.90');
  });

  it.each(['read mark', 'computed total'] as const)('the fill is still no floor after the %s moves to the exchange reading (R-PR2206-1 B1)', async (mark) => {
    await db.update(schema.ipos).set({ listingExchanges: ['BSE'] } as never).where(eq(schema.ipos.id, IPO_ID));
    await run();
    const first = (await exchange('BSE', 0.9))!;
    if (mark === 'read mark') await markReading(marks(), IPO_ID, 'BSE', first, '2026-12-10T11:30:00.000Z');
    else await marks().trackFieldUpdate({ ipoId: IPO_ID, tableName: 'subscriptions', rowKey: '', fieldName: 'totalSubscription', source: 'BSE', confidence: 100, dataLineage: { method: SUBSCRIPTION_COMPUTED_METHOD, snapshotId: first }, updatedBy: 'TEST' } as never);
    expect(await exchange('BSE', 0.95)).not.toBeNull();
    expect((await new SubscriptionRepository(db as never, noRedis).findShown(IPO_ID))?.totalSubscription).toBe('0.95');
  });

  it('still refuses a lower reading over an exchange figure', async () => {
    await db.insert(schema.subscriptions).values({ ipoId: IPO_ID, totalSubscription: '1.20', scope: 'CONSOLIDATED', timestamp: new Date('2026-12-10T12:00:00Z') } as never);
    expect(await exchange('BSE', 0.9)).toBeNull();
    expect((await subs()).map((r) => r.totalSubscription)).toEqual(['1.20']);
  });

  it('writes nothing twice', async () => {
    await run();
    const s = await run();
    expect(s.written).toEqual({});
    expect(await subs()).toHaveLength(1);
  });

  it('adds no subscription after an exchange reading, and keeps stored values', async () => {
    await db.insert(schema.subscriptions).values({ ipoId: IPO_ID, timestamp: new Date('2026-12-10T12:00:00Z'), totalSubscription: '1.06', scope: 'NSE_ONLY' } as never);
    await run();
    expect(await subs()).toHaveLength(1);
  });

  it('blanks a lead manager website and keeps the company one (OD-300)', async () => {
    const read = async () => (await db.select().from(schema.ipos).where(eq(schema.ipos.id, IPO_ID)))[0].companyWebsite;
    const sweep = () => sweepIntermediaryWebsites({ db: db as never, redis: noRedis, filterPatchUnderHold: filterPatchUnderHold as never, logger: silent });
    await db.update(schema.ipos).set({ companyWebsite: 'https://www.narnolia.com', leadManagers: ['Narnolia Financial Services Limited'] }).where(eq(schema.ipos.id, IPO_ID));
    expect((await sweep()).failed).toEqual([]);
    expect(await read()).toBeNull();
    await db.update(schema.ipos).set({ companyWebsite: 'https://www.offerfill.in' }).where(eq(schema.ipos.id, IPO_ID));
    await sweep();
    expect(await read()).toBe('https://www.offerfill.in');
  });
});
