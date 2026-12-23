import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import Redis from 'ioredis';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runListedExchangeSync, type ExchangeLists } from '../../src/services/listed-exchange-sync';
import { indexBseScrips } from '../../src/scrapers/bse-scrip-master';
import type { IdentityDb } from '../../src/services/identity-db';

/**
 * Rows E-listing-venue-missing-bse and E-mksons-wrong-nse-symbol on real Postgres (ipodhan_test). Stored shapes are
 * prod's (provenance run 51380543307); list records are EQUITY_L.csv and BSE's scrip list on 23 Dec 2026.
 * Run: npx vitest run -c vitest.integration.config.ts tests/integration/listed-exchange-sync.integration.test.ts
 */
let db: IdentityDb;
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
const ids: Record<string, string> = {};

const LISTS: ExchangeLists = {
  nse: [
    { symbol: 'DEEPA', name: 'Deepa Jewellers Limited', listingIso: '2026-09-08', isin: 'INE1M2N01020', board: 'MAIN' },
    { symbol: 'MKJEWELS', name: 'M. K. Sons Fine Jewels Limited', listingIso: '2026-11-04', isin: 'INE2IXO01012', board: 'MAIN' },
  ],
  bse: indexBseScrips([
    { scripCode: '544903', name: 'Deepa Jewellers Ltd', isin: 'INE1M2N01020', group: 'B', status: 'Active' },
    { scripCode: '545017', name: 'M.K. Sons Fine Jewels Ltd', isin: 'INE2IXO01012', group: 'B', status: 'Active' },
  ]),
};

const clean = () => db.execute(sql`DELETE FROM ipos WHERE slug LIKE 'lsync-%'`);

const add = async (slug: string, name: string, isin: string, symbol: string, exchanges: string[], holder: string) => {
  ids[slug] = rows<{ id: string }>(await db.execute(sql`
    INSERT INTO ipos (slug, company_name, status, segment, offering_type, isin, symbol, listing_exchanges, open_date, close_date, listing_date)
    VALUES (${slug}, ${name}, 'LISTED', 'MAINBOARD', 'IPO', ${isin}, ${symbol}, ${JSON.stringify(exchanges)}::jsonb, '2026-09-01', '2026-09-03', '2026-09-08')
    RETURNING id::text AS id`))[0].id;
  await db.execute(sql`INSERT INTO ipo_details (ipo_id, exchanges, data_source) VALUES (${ids[slug]}, ARRAY['NSE','BSE'], 'DRHP')`);
  await db.execute(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, updated_by)
    VALUES (${ids[slug]}, 'ipos', '', 'listingExchanges', ${holder}, 100, 'SYSTEM')`);
};

const stored = async (slug: string) =>
  rows<{ symbol: string; exchanges: string[] }>(await db.execute(sql`SELECT symbol, listing_exchanges AS exchanges FROM ipos WHERE id = ${ids[slug]}`))[0];

beforeAll(async () => {
  db = (await getTestDb()) as unknown as IdentityDb;
  await clean();
  await add('lsync-deepa', 'Deepa Jewellers Limited', 'INE1M2N01020', 'DEEPA', ['NSE'], 'DRHP');
  await add('lsync-mksons', 'M. K. Sons Fine Jewels Limited', 'INE2IXO01012', 'MKSONS', ['NSE', 'BSE'], 'NSE');
  // The issue-time NSE key pins ipos.symbol (OD-85) until it moves.
  await db.execute(sql`INSERT INTO ipo_source_keys (ipo_id, source, key_type, key_value, binding_value, state, bound_via, bound_by)
    VALUES (${ids['lsync-mksons']}, 'NSE', 'NSE_ISSUE', 'MKSONS|EQ', 'MKSONS|EQ', 'ACTIVE', 'NAME', 'test')`);
});

afterAll(async () => {
    redis.disconnect();
  await clean();
  await cleanupTestDb();
});

const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379/15', { lazyConnect: true });

describe('listed exchange sync on Postgres', () => {
  it('writes nothing when one run would change more rows than the limit', async () => {
    const result = await runListedExchangeSync(db, redis, LISTS, { maxRows: 1 });
    expect(result.aborted).toBeGreaterThan(1);
    expect(result.changed).toEqual([]);
    expect((await stored('lsync-deepa')).exchanges).toEqual(['NSE']);
    expect((await stored('lsync-mksons')).symbol).toBe('MKSONS');
  });

  it('adds the missing board, takes the NSE list symbol past the issue key, and is quiet on a second run', async () => {
    const first = await runListedExchangeSync(db, redis, LISTS);
    expect(first.failed).toEqual([]);
    expect(first.changed.filter((c) => c.slug.startsWith('lsync-'))).toEqual([
      { slug: 'lsync-deepa', exchanges: ['NSE', 'BSE'], symbol: undefined },
      { slug: 'lsync-mksons', symbol: 'MKJEWELS', exchanges: undefined },
    ]);

    expect(await stored('lsync-deepa')).toEqual({ symbol: 'DEEPA', exchanges: ['NSE', 'BSE'] });
    // The document still holds Deepa's set (OD-129).
    expect(rows(await db.execute(sql`SELECT source::text AS source FROM field_sources WHERE ipo_id = ${ids['lsync-deepa']} AND field_name = 'listingExchanges'`))).toEqual([{ source: 'DRHP' }]);

    expect((await stored('lsync-mksons')).symbol).toBe('MKJEWELS');
    expect(rows(await db.execute(sql`SELECT kind::text AS kind, value FROM ipo_identifier_aliases WHERE ipo_id = ${ids['lsync-mksons']}`))).toEqual([{ kind: 'SYMBOL', value: 'MKSONS' }]);
    expect(rows(await db.execute(sql`SELECT key_value AS key, state::text AS state FROM ipo_source_keys WHERE ipo_id = ${ids['lsync-mksons']} ORDER BY key_value`)))
      .toEqual([{ key: 'MKJEWELS|EQ', state: 'ACTIVE' }, { key: 'MKSONS|EQ', state: 'SUPERSEDED' }]);
    expect(rows(await db.execute(sql`SELECT source::text AS source, previous_value AS previous FROM field_sources WHERE ipo_id = ${ids['lsync-mksons']} AND field_name = 'symbol'`)))
      .toEqual([{ source: 'NSE', previous: 'MKSONS' }]);

    const second = await runListedExchangeSync(db, redis, LISTS);
    expect(second.changed.filter((c) => c.slug.startsWith('lsync-'))).toEqual([]);
  });

  it('writes nothing to a row an admin has locked', async () => {
    await db.execute(sql`UPDATE ipos SET listing_exchanges = '["NSE"]'::jsonb, scraper_locked = true WHERE id = ${ids['lsync-deepa']}`);
    const result = await runListedExchangeSync(db, redis, LISTS);
    expect(result.failed).toEqual([]);
    expect(result.held.find((h) => h.slug === 'lsync-deepa')?.reasons).toEqual(['held: listingExchanges']);
    expect((await stored('lsync-deepa')).exchanges).toEqual(['NSE']);
  });
});
