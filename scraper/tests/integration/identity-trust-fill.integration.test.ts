import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { identityRulesFrom } from '@ipodhan/shared/write-path';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runBseKeyFill } from '../../src/services/identity-daily';
import { reportPagesOf } from '../../src/services/chittorgarh-page-link';
import { parseBseTrustUnits } from '../../src/scrapers/bse-trust-units';
import { indexBseScrips } from '../../src/scrapers/bse-scrip-master';
import type { IdentityDb } from '../../src/services/identity-db';

/**
 * The BSE key fill over REIT, SM REIT and InvIT rows on real Postgres, with the real list records and BSE lines.
 * Run: npx vitest run -c vitest.integration.config.ts tests/integration/identity-trust-fill.integration.test.ts
 */
const read = (f: string) => fs.readFileSync(path.join(__dirname, '../fixtures', f), 'utf8');
const pages = reportPagesOf(JSON.parse(read('chittorgarh/report-82-trust-units-2026-12-23.json')));
const units = parseBseTrustUnits(read('bse/bhavcopy-cm-20261218-trust-units.sample.csv'), 'https://www.bseindia.com/bhav.csv');
const pageUrl = (id: string) => pages.find((p) => p.pageId === id)!.url;
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
let db: IdentityDb;
const wanted: string[][] = [];

const clean = () => db.execute(sql`DELETE FROM ipos WHERE slug LIKE 'trfl-%'`);
const add = async (slug: string, name: string, type: string, open: string, close: string, pageId: string) =>
  rows<{ id: string }>(await db.execute(sql`
    INSERT INTO ipos (slug, company_name, status, offering_type, open_date, close_date, listing_date, verifier_url)
    VALUES (${slug}, ${name}, 'LISTED', ${type}, ${open}, ${close}, ${close}, ${pageUrl(pageId)}) RETURNING id::text AS id`))[0].id;
const keys = async (id: string) => rows<{ isin: string | null; code: string | null }>(await db.execute(sql`SELECT isin, bse_scrip_code AS code FROM ipos WHERE id = ${id}`))[0];
const fill = () => runBseKeyFill(db, null, identityRulesFrom([]), indexBseScrips([]), pages, '2026-12-23',
  async (_today, isins) => { wanted.push([...isins].sort()); return { units, problem: null }; });

beforeAll(async () => { db = (await getTestDb()) as unknown as IdentityDb; });
beforeEach(async () => { await clean(); wanted.length = 0; });
afterAll(async () => { await clean(); await cleanupTestDb(); });

describe('BSE key fill of trust units', () => {
  it('fills a REIT, an InvIT and an SM REIT stored as IPO, with the source recorded', async () => {
    const bagmane = await add('trfl-bagmane', 'Bagmane Prime Office REIT', 'REITS', '2026-05-05', '2026-05-07', '3090');
    const citius = await add('trfl-citius', 'Citius Transnet Investment Trust', 'INVITS', '2026-04-17', '2026-04-21', '2862');
    const celestia = await add('trfl-celestia', 'Property Share Investment Trust-Propshare Celestia', 'IPO', '2026-04-10', '2026-04-16', '2965');
    const out = await fill();
    expect(out.failed).toEqual([]);
    expect(out.refused).toEqual([]);
    expect(await keys(bagmane)).toEqual({ isin: 'INE2OVN25015', code: '544758' });
    expect(await keys(citius)).toEqual({ isin: 'INE2Q7823014', code: '544753' });
    expect(await keys(celestia)).toEqual({ isin: 'INE19RO25039', code: '544752' });
    expect(wanted).toEqual([['INE19RO25039', 'INE2OVN25015', 'INE2Q7823014']]);
    const stamp = rows<{ source: string; method: string }>(await db.execute(sql`
      SELECT source::text AS source, data_lineage->>'method' AS method FROM field_sources WHERE ipo_id = ${celestia} AND field_name = 'bseScripCode'`));
    expect(stamp).toEqual([{ source: 'BSE', method: 'BSE_BHAVCOPY' }]);
  });

  it('writes nothing when two rows share one page', async () => {
    const a = await add('trfl-bagmane', 'Bagmane Prime Office REIT', 'REITS', '2026-05-05', '2026-05-07', '3090');
    const b = await add('trfl-bagmane-twin', 'Bagmane Prime Office REIT', 'REITS', '2026-05-05', '2026-05-07', '3090');
    await fill();
    expect([await keys(a), await keys(b)]).toEqual([{ isin: null, code: null }, { isin: null, code: null }]);
  });

  it('never gives one code to a second row', async () => {
    await add('trfl-holder', 'Trfl Other Trust', 'INVITS', '2026-05-05', '2026-05-07', '3192');
    await db.execute(sql`UPDATE ipos SET bse_scrip_code = '544758' WHERE slug = 'trfl-holder'`);
    const bagmane = await add('trfl-bagmane', 'Bagmane Prime Office REIT', 'REITS', '2026-05-05', '2026-05-07', '3090');
    const out = await fill();
    expect(out.refused).toContain('trfl-bagmane');
    expect(await keys(bagmane)).toEqual({ isin: null, code: null });
  });

  it('reports a failed read of the daily file, so the cycle does not mark the day done', async () => {
    await add('trfl-bagmane', 'Bagmane Prime Office REIT', 'REITS', '2026-05-05', '2026-05-07', '3090');
    const out = await runBseKeyFill(db, null, identityRulesFrom([]), indexBseScrips([]), pages, '2026-12-23', async () => { throw new Error('socket closed'); });
    expect(out.sourceError).toBe('socket closed');
    expect(out.filled).toEqual([]);
  });

  it('reads no trust file when no trust row is waiting', async () => {
    await fill();
    expect(wanted).toEqual([]);
  });
});
