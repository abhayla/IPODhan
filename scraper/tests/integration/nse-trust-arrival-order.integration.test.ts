/**
 * A REIT or InvIT read from NSE, BSE and Chittorgarh ends as ONE record whatever arrives first, even though
 * Chittorgarh types any name ending in "Trust" as InvIT. Real save path on Postgres (ipodhan_test).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { sql, like } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { db, IPORepository } from '@ipodhan/shared';
import { offeringTypeFromBusinessTrustName } from '../../src/utils/data-validation.js';
import { getTestDb, cleanupTestDb } from '../test-utils/db.js';
import { upsertIPO } from '../../src/services/data-persister.js';
import { transformIPOData } from '../../src/scrapers/nse-api-client.js';

const PREFIX = 'Wonetrust';
const NAME = `${PREFIX} Realty Trust`;
const DATES = { openDate: '2026-12-30', closeDate: '2027-01-05' };
const BAND = { priceRangeMin: 100, priceRangeMax: 110 };

type Source = 'NSE' | 'BSE' | 'CHITTORGARH';
const ORDERS: Source[][] = [
  ['NSE', 'BSE', 'CHITTORGARH'], ['NSE', 'CHITTORGARH', 'BSE'], ['BSE', 'NSE', 'CHITTORGARH'],
  ['BSE', 'CHITTORGARH', 'NSE'], ['CHITTORGARH', 'NSE', 'BSE'], ['CHITTORGARH', 'BSE', 'NSE'],
];

const record = (source: Source, series: string): Record<string, unknown> => {
  if (source === 'NSE') {
    return transformIPOData({ companyName: NAME, series, issuePrice: 'Rs.100 to Rs.110', issueStartDate: '30-Dec-2026', issueEndDate: '05-Jan-2027', status: 'Active' }) as never;
  }
  if (source === 'BSE') {
    return { companyName: NAME, offeringType: 'IPO', segment: 'MAINBOARD', listingExchange: 'BSE', status: 'UPCOMING', ...DATES, ...BAND };
  }
  return {
    companyName: NAME, offeringType: offeringTypeFromBusinessTrustName(NAME), segment: null, status: 'UPCOMING', ...DATES, ...BAND,
    sourceKeys: [{ source: 'CHITTORGARH', keyType: 'CG_PAGE_ID', keyValue: '990001' }],
  };
};

const mine = () => db.select().from(schema.ipos).where(like(schema.ipos.companyName, `${PREFIX}%`));
const holds = async () => {
  const r = await db.execute(sql`SELECT count(*)::int AS n FROM audit_logs WHERE action_type = 'IDENTITY_HELD_FOR_REVIEW'`);
  return (r.rows[0] as { n: number }).n;
};

describe.skipIf(!process.env.DATABASE_URL)('a trust read from three sources is one record', () => {
  // No cache, but `get` must return a promise: with `null` it threw before the cache read was raced,
  // leaving the read's 2s timeout to reject with nobody listening.
  const noCache = { get: async () => null, setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] };
  const repo = () => new IPORepository(db as never, noCache as never);
  const save = async (source: Source, series: string) => {
    try {
      await upsertIPO(repo(), record(source, series) as never, source);
    } catch (error) {
      if (!/held for review/i.test(String(error))) throw error;
    }
  };
  const cleanup = async () => {
    await db.execute(sql`DELETE FROM ipos`);
    await db.execute(sql`DELETE FROM audit_logs WHERE action_type = 'IDENTITY_HELD_FOR_REVIEW'`);
  };

  beforeAll(async () => {
    await getTestDb();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T13:00:00+05:30') });
  });
  beforeEach(cleanup);
  afterAll(async () => {
    vi.useRealTimers();
    await cleanup();
    await cleanupTestDb();
  });

  // BSE names no trust type. When it is first, the page starts as an IPO and an exchange's trust record is held.
  const cases = ['REIT', 'InvIT'].flatMap((series) => ORDERS.map((order) => ({ series, order, label: order.join(', ') })));
  it.each(cases)('$series, arriving $label: one record, read twice', async ({ series, order }) => {
    for (const source of [...order, ...order]) await save(source, series);
    const rows = await mine();
    expect(rows.map((r) => [r.companyName, r.closeDate])).toEqual([[NAME, DATES.closeDate]]);
    if (order[0] === 'BSE') {
      expect(rows[0].offeringType).toBe('IPO');
      expect(await holds()).toBeGreaterThan(0);
    } else {
      expect(['REITS', 'INVITS']).toContain(rows[0].offeringType);
      expect(await holds()).toBe(0);
    }
    // Chittorgarh's guess may retype a REIT to InvIT, as before: one family, one record.
  });
});
