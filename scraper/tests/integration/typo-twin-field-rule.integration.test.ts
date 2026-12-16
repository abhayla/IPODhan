import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { IPORepository } from '@ipodhan/shared';

/**
 * E-typo-twin-blank-field (OD-233): through the REAL IPORepository.mergeDuplicateInto, a typo twin whose issue size and
 * price band disagree is settled by recorded source. Values are the real Global Ocean pair read from staging 16 Dec 2026:
 * survivor (ISIN INE1ITY01011) 288,540,800 and 74/74; dropped (Chittorgarh row) 304,100,000 and 74/78.
 * Run from scraper/: npx vitest run -c vitest.integration.config.ts tests/integration/typo-twin-field-rule.integration.test.ts
 */
const DATABASE_URL = process.env.DATABASE_URL;
const [K1, D1] = ['00000000-0000-4000-9901-0000000000a1', '00000000-0000-4000-9901-0000000000a2'];
const [K2, D2] = ['00000000-0000-4000-9901-0000000000b1', '00000000-0000-4000-9901-0000000000b2'];
const [K3, D3] = ['00000000-0000-4000-9901-0000000000c1', '00000000-0000-4000-9901-0000000000c2'];
const [K4, D4] = ['00000000-0000-4000-9901-0000000000d1', '00000000-0000-4000-9901-0000000000d2'];
const [K5, D5] = ['00000000-0000-4000-9901-0000000000e1', '00000000-0000-4000-9901-0000000000e2'];
const [K6, D6] = ['00000000-0000-4000-9901-0000000000f1', '00000000-0000-4000-9901-0000000000f2'];
const IDS = [K1, D1, K2, D2, K3, D3, K4, D4, K5, D5, K6, D6];

let pool: Pool;
let repo: IPORepository;
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [] } as never;

async function cleanup() {
  await pool.query(`DELETE FROM ipo_merge_log WHERE drop_ipo_id = ANY($1::uuid[]) OR keep_ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipo_slug_redirects WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM field_sources WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipos WHERE id = ANY($1::uuid[])`, [IDS]);
}

async function plant(keep: string, drop: string, tag: string) {
  await pool.query(
    `INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, close_date, listing_date, issue_size, price_range_min, price_range_max, isin)
     VALUES ($1, 'GLOBAL OCEAN LOGISTICS INDA LIMITED', $3, 'IPO', 'SME', 'LISTED', '2025-12-16', '2025-12-18', '2025-12-24', 288540800.00, 74, 74, 'INE1ITY01011'),
            ($2, 'Global Ocean Logistics India',          $4, 'IPO', 'SME', 'LISTED', '2025-12-17', '2025-12-19', '2025-12-24', 304100000.00, 74, 78, NULL)`,
    [keep, drop, `t-typo-keep-${tag}`, `t-typo-drop-${tag}`]
  );
}
async function source(ipo: string, field: string, src: string) {
  await pool.query(`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) VALUES ($1, 'ipos', $2, $3, 90)`, [ipo, field, src]);
}
const merge = (keep: string, drop: string) =>
  repo.mergeDuplicateInto(keep, drop, { apply: true, mergedBy: 'typo-twin-field-rule.test', forceDifferentName: true, skipUnsourcedCarry: true, typoTwin: true, allowProd: false });
const survivor = async (id: string) => (await pool.query(`SELECT issue_size::text AS s, price_range_min AS lo, price_range_max AS hi FROM ipos WHERE id = $1`, [id])).rows[0];

beforeAll(async () => {
  if (!DATABASE_URL) return;
  const db = await getTestDb();
  pool = (db as unknown as { $client: Pool }).$client;
  repo = new IPORepository(db as never, noRedis);
  await cleanup();
});
afterAll(async () => {
  if (!pool) return;
  await cleanup();
  await cleanupTestDb();
});

describe.skipIf(!DATABASE_URL)('typo-twin merge settles disagreeing issue size and price band by recorded source', () => {
  it('survivor sourced: its values stand', async () => {
    await plant(K1, D1, 'a');
    for (const f of ['issueSize', 'priceRangeMin', 'priceRangeMax']) await source(K1, f, 'NSE');
    await merge(K1, D1);
    expect(await survivor(K1)).toEqual({ s: '288540800.00', lo: 74, hi: 74 });
  });

  it('only the dropped row sourced: its values replace the survivor with the dropped source, and unmerge restores', async () => {
    await plant(K2, D2, 'b');
    for (const f of ['issueSize', 'priceRangeMin', 'priceRangeMax']) await source(D2, f, 'CHITTORGARH');
    await merge(K2, D2);
    expect(await survivor(K2)).toEqual({ s: '304100000.00', lo: 74, hi: 78 });
    const fs = await pool.query(`SELECT field_name, source FROM field_sources WHERE ipo_id = $1 AND field_name IN ('issueSize','priceRangeMax')`, [K2]);
    expect(fs.rows.map((r) => r.source)).toEqual(['CHITTORGARH', 'CHITTORGARH']);
    const log = await pool.query(`SELECT id FROM ipo_merge_log WHERE drop_ipo_id = $1`, [D2]);
    await repo.unmergeDuplicate(log.rows[0].id, { apply: true, unmergedBy: 'typo-twin-field-rule.test' } as never);
    expect(await survivor(K2)).toEqual({ s: '288540800.00', lo: 74, hi: 74 });
  });

  it('neither sourced: both are blanked and awaited, never guessed, with no provenance written', async () => {
    await plant(K3, D3, 'c');
    await merge(K3, D3);
    expect(await survivor(K3)).toEqual({ s: null, lo: null, hi: null });
    const fs = await pool.query(`SELECT 1 FROM field_sources WHERE ipo_id = $1 AND field_name IN ('issueSize','priceRangeMin','priceRangeMax')`, [K3]);
    expect(fs.rows).toHaveLength(0);
  });
  it('half-sourced band (survivor min sourced, max not, dropped unsourced): both ends blank, no stale provenance row, unmerge restores both', async () => {
    await plant(K4, D4, 'd');
    await source(K4, 'issueSize', 'NSE');
    await source(K4, 'priceRangeMin', 'NSE');
    await merge(K4, D4);
    expect(await survivor(K4)).toEqual({ s: '288540800.00', lo: null, hi: null });
    const fs = await pool.query(`SELECT field_name FROM field_sources WHERE ipo_id = $1 AND field_name IN ('priceRangeMin','priceRangeMax')`, [K4]);
    expect(fs.rows).toHaveLength(0);
    const log = await pool.query(`SELECT id FROM ipo_merge_log WHERE drop_ipo_id = $1`, [D4]);
    await repo.unmergeDuplicate(log.rows[0].id, { apply: true, unmergedBy: 'typo-twin-field-rule.test' } as never);
    expect(await survivor(K4)).toEqual({ s: '288540800.00', lo: 74, hi: 74 });
    const back = await pool.query(`SELECT field_name, source FROM field_sources WHERE ipo_id = $1 AND field_name = 'priceRangeMin'`, [K4]);
    expect(back.rows).toEqual([{ field_name: 'priceRangeMin', source: 'NSE' }]);
  });
  it('admin-entered band end on the survivor: the merge is refused, nothing is blanked and the ADMIN marker stays', async () => {
    await plant(K5, D5, 'e');
    await source(K5, 'issueSize', 'NSE');
    await source(K5, 'priceRangeMin', 'ADMIN');
    await expect(merge(K5, D5)).rejects.toThrow(/held for review/);
    expect(await survivor(K5)).toEqual({ s: '288540800.00', lo: 74, hi: 74 });
    const fs = await pool.query(`SELECT source FROM field_sources WHERE ipo_id = $1 AND field_name = 'priceRangeMin'`, [K5]);
    expect(fs.rows).toEqual([{ source: 'ADMIN' }]);
    const dropped = await pool.query(`SELECT 1 FROM ipos WHERE id = $1`, [D5]);
    expect(dropped.rows).toHaveLength(1);
  });
  it('survivor fully sourced by NSE, dropped row holds an ADMIN band end: refused, the dropped row and its ADMIN marker stay', async () => {
    await plant(K6, D6, 'f');
    for (const f of ['issueSize', 'priceRangeMin', 'priceRangeMax']) await source(K6, f, 'NSE');
    await source(D6, 'priceRangeMax', 'ADMIN');
    await expect(merge(K6, D6)).rejects.toThrow(/held for review/);
    expect((await pool.query(`SELECT 1 FROM ipos WHERE id = $1`, [D6])).rows).toHaveLength(1);
    expect((await pool.query(`SELECT source FROM field_sources WHERE ipo_id = $1 AND field_name = 'priceRangeMax'`, [D6])).rows).toEqual([{ source: 'ADMIN' }]);
  });
});
