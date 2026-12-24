// implements: OD-327 — the debut key fill on real Postgres: old listed rows with no code get one, with its source.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runListingDebutKeyFill } from '../../src/services/listing-debut-key';
import { parseDailyFile } from '../../src/services/listing-day-price';
import { indexBseScrips } from '../../src/scrapers/bse-scrip-master';
import type { IdentityDb } from '../../src/services/identity-db';

const HEADER = 'TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,FininstrmActlXpryDt,StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,TtlTrfVal,TtlNbOfTxsExctd,SsnId,NewBrdLotQty,Rmks,Rsvd1,Rsvd2,Rsvd3,Rsvd4';
const URL = 'https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_20261216_F_0000.CSV';
// The real Sobo Films line of that file.
const day = async () => ({
  state: 'ok' as const, url: URL,
  rows: parseDailyFile(`${HEADER}\n2026-12-16,2026-12-16,CM,BSE,STK,545064,INE1NXX01015,SOBO,MT,,,,,SOBO Films Holding Limited,79.00,79.00,79.00,79.00,79.00,0.00,,79.00,,,348800,27555200.00,79,F1,1600,,,,,`, 'BSE')!,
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
  it('stores the BSE code and ISIN of a just-listed IPO, with the file as its source', async () => {
    const id = await add('dbut-sobo', 'Sobo Films Holdings', '2026-12-16');
    const out = await fill();
    expect(out.failed).toEqual([]);
    expect(rows(await db.execute(sql`SELECT isin, bse_scrip_code AS code FROM ipos WHERE id = ${id}`))).toEqual([{ isin: 'INE1NXX01015', code: '545064' }]);
    expect(rows(await db.execute(sql`
      SELECT source::text AS source, data_lineage->>'method' AS method, data_lineage->>'od' AS od FROM field_sources
       WHERE ipo_id = ${id} AND field_name = 'bseScripCode'`))).toEqual([{ source: 'BSE', method: 'BSE_BHAVCOPY', od: 'OD-327' }]);
    expect((await fill()).filled).toEqual([]);
  });

  it('leaves a listing older than 30 days untouched (D113)', async () => {
    await add('dbut-old', 'Sobo Films Holdings', '2026-11-23');
    expect(await fill()).toMatchObject({ candidates: 0, filled: [] });
  });

  it('gives a dual-listed NSE match its BSE code in the same run', async () => {
    const id = await add('dbut-dual', 'Dbut Dual Listed Ltd', '2026-12-01');
    const master = indexBseScrips([{ scripCode: '999001', name: 'Dbut Dual Listed Ltd', isin: 'INE000D01999', group: 'B', status: 'Active' }]);
    const nseRows = [{ symbol: 'DBUTDUAL', name: 'Dbut Dual Listed Limited', listingIso: '2026-12-01', isin: 'INE000D01999', board: 'MAIN' as const }];
    await runListingDebutKeyFill(db, null, { master, nseRows }, '2026-12-24', day);
    expect(rows(await db.execute(sql`SELECT isin, bse_scrip_code AS code FROM ipos WHERE id = ${id}`))).toEqual([{ isin: 'INE000D01999', code: '999001' }]);
    expect(rows(await db.execute(sql`
      SELECT field_name AS field, source::text AS source FROM field_sources WHERE ipo_id = ${id} ORDER BY field_name`)))
      .toEqual([{ field: 'bseScripCode', source: 'BSE' }, { field: 'isin', source: 'NSE' }]);
  });

  it('never gives one code to a second row', async () => {
    await add('dbut-holder', 'Dbut Holder Ltd', '2019-01-01');
    await db.execute(sql`UPDATE ipos SET bse_scrip_code = '545064' WHERE slug = 'dbut-holder'`);
    await add('dbut-sobo', 'Sobo Films Holdings', '2026-12-16');
    expect((await fill()).refused).toEqual(['dbut-sobo']);
  });
});
