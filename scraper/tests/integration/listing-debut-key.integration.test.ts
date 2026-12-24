// implements: OD-327 — the debut key fill on real Postgres: old listed rows with no code get one, with its source.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runListingDebutKeyFill } from '../../src/services/listing-debut-key';
import { parseDailyFile } from '../../src/services/listing-day-price';
import { indexBseScrips } from '../../src/scrapers/bse-scrip-master';
import type { IdentityDb } from '../../src/services/identity-db';

const HEADER = 'SC_CODE,SC_NAME,SC_GROUP,SC_TYPE,OPEN,HIGH,LOW,CLOSE,LAST,PREVCLOSE,NO_TRADES,NO_OF_SHRS,NET_TURNOV,TDCLOINDI,ISIN_CODE,TRADING_DATE,FILLER2,FILLER3';
const URL = 'https://www.bseindia.com/download/BhavCopy/Equity/EQ_ISINCODE_021220.zip';
const day = async () => ({
  state: 'ok' as const, url: URL,
  rows: parseDailyFile(`${HEADER}\n543247,NETPIX      ,TS,Q,30.15,30.15,30.00,30.05,30.05,0.00,10,40000,1202800.00,,INE0D5F01013,02-Dec-20,,`, 'BSE')!,
});
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
let db: IdentityDb;
const clean = () => db.execute(sql`DELETE FROM ipos WHERE slug LIKE 'dbut-%'`);
const add = async (slug: string, name: string, listed: string) =>
  rows<{ id: string }>(await db.execute(sql`
    INSERT INTO ipos (slug, company_name, status, offering_type, listing_date)
    VALUES (${slug}, ${name}, 'LISTED', 'IPO', ${listed}) RETURNING id::text AS id`))[0].id;
const fill = () => runListingDebutKeyFill(db, null, { master: indexBseScrips([]), nseRows: [] }, '2026-12-24', day);

beforeAll(async () => { db = (await getTestDb()) as unknown as IdentityDb; });
beforeEach(async () => { await clean(); });
afterAll(async () => { await clean(); await cleanupTestDb(); });

describe('listing debut key fill', () => {
  it('stores the BSE code and ISIN of a years-old listing, with the file as its source', async () => {
    const id = await add('dbut-netpix', 'NET PIX SHORTS DIGITAL MEDIA LTD', '2020-12-02');
    const out = await fill();
    expect(out.failed).toEqual([]);
    expect(rows(await db.execute(sql`SELECT isin, bse_scrip_code AS code FROM ipos WHERE id = ${id}`))).toEqual([{ isin: 'INE0D5F01013', code: '543247' }]);
    expect(rows(await db.execute(sql`
      SELECT source::text AS source, data_lineage->>'method' AS method, data_lineage->>'od' AS od FROM field_sources
       WHERE ipo_id = ${id} AND field_name = 'bseScripCode'`))).toEqual([{ source: 'BSE', method: 'BSE_BHAVCOPY', od: 'OD-327' }]);
    expect((await fill()).filled).toEqual([]);
  });

  it('gives a dual-listed NSE match its BSE code in the same run', async () => {
    const id = await add('dbut-dual', 'Dbut Dual Listed Ltd', '2021-12-31');
    const master = indexBseScrips([{ scripCode: '999001', name: 'Dbut Dual Listed Ltd', isin: 'INE000D01999', group: 'B', status: 'Active' }]);
    const nseRows = [{ symbol: 'DBUTDUAL', name: 'Dbut Dual Listed Limited', listingIso: '2021-12-31', isin: 'INE000D01999', board: 'MAIN' as const }];
    await runListingDebutKeyFill(db, null, { master, nseRows }, '2026-12-24', day);
    expect(rows(await db.execute(sql`SELECT isin, bse_scrip_code AS code FROM ipos WHERE id = ${id}`))).toEqual([{ isin: 'INE000D01999', code: '999001' }]);
    expect(rows(await db.execute(sql`
      SELECT field_name AS field, source::text AS source FROM field_sources WHERE ipo_id = ${id} ORDER BY field_name`)))
      .toEqual([{ field: 'bseScripCode', source: 'BSE' }, { field: 'isin', source: 'NSE' }]);
  });

  it('never gives one code to a second row', async () => {
    await add('dbut-holder', 'Dbut Holder Ltd', '2019-01-01');
    await db.execute(sql`UPDATE ipos SET bse_scrip_code = '543247' WHERE slug = 'dbut-holder'`);
    await add('dbut-netpix', 'NET PIX SHORTS DIGITAL MEDIA LTD', '2020-12-02');
    expect((await fill()).refused).toEqual(['dbut-netpix']);
  });
});
