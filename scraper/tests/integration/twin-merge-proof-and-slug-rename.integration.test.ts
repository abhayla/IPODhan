import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { IPORepository } from '@ipodhan/shared';
import { getSlugRedirectKey } from '@ipodhan/shared/cache/cache-keys';
import { runSlugRenames } from '../../src/services/slug-rename.js';

/**
 * OD-253 / OD-254 through the real repository: the merge records its proof, puts the official name on the survivor,
 * and both a merge and a rename delete the cached redirect of every old slug of the IPO.
 * Values: the Global Ocean pair (BSE scrip master lists INE1ITY01011 as "Global Ocean Logistics India Limited") and
 * the Purple Style Labs slug, both read from production on 23 Dec 2026.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const [KEEP, DROP, BRAND] = ['00000000-0000-4000-9902-0000000000a1', '00000000-0000-4000-9902-0000000000a2', '00000000-0000-4000-9902-0000000000b1'];
const IDS = [KEEP, DROP, BRAND];
const PROOF = `ISIN INE1ITY01011 (recorded from BSE) is listed by BSE's scrip master as "Global Ocean Logistics India Limited"`;

let pool: Pool;
let db: Awaited<ReturnType<typeof getTestDb>>;
const deleted: string[] = [];
const redis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async (...k: string[]) => (deleted.push(...k), k.length), keys: async () => [] } as never;

async function cleanup() {
  await pool.query(`DELETE FROM ipo_merge_log WHERE drop_ipo_id = ANY($1::uuid[]) OR keep_ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipo_slug_redirects WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM field_sources WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipos WHERE id = ANY($1::uuid[])`, [IDS]);
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  db = await getTestDb();
  pool = (db as unknown as { $client: Pool }).$client;
  await cleanup();
  await pool.query(
    `INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, close_date, listing_date, isin)
     VALUES ($1, 'GLOBAL OCEAN LOGISTICS INDA LIMITED', 't-od254-inda', 'IPO', 'SME', 'LISTED', '2025-12-16', '2025-12-18', '2025-12-24', 'INE1ITY01011'),
            ($2, 'Global Ocean Logistics India Limited', 't-od254-india', 'IPO', 'SME', 'LISTED', '2025-12-17', '2025-12-19', '2025-12-24', NULL),
            ($3, 'Purple Style Labs Limited', 'purple-style-labs-ltd-pernia-s-pop-up-studio-ipo', 'IPO', 'MAINBOARD', 'LISTED', '2026-08-31', '2026-09-02', '2026-09-07', NULL)`,
    IDS
  );
  await pool.query(`INSERT INTO ipo_slug_redirects (old_slug, ipo_id, reason) VALUES ('t-od254-oldest', $1, 'DUPLICATE_MERGE'), ('t-od254-purple-old', $2, 'DUPLICATE_MERGE')`, [KEEP, BRAND]);
});
afterAll(async () => {
  if (!pool) return;
  await cleanup();
  await cleanupTestDb();
});

describe.skipIf(!DATABASE_URL)('twin merge proof and slug rename (OD-253, OD-254)', () => {
  it('a proven merge names the official company, logs the proof and clears every old redirect key; unmerge restores', async () => {
    const repo = new IPORepository(db as never, redis);
    deleted.length = 0;
    await repo.mergeDuplicateInto(KEEP, DROP, {
      apply: true, mergedBy: 'od254.test', forceDifferentName: true, skipUnsourcedCarry: true, typoTwin: true, allowProd: false,
      proof: PROOF, correctedName: 'Global Ocean Logistics India Limited',
    });
    const name = async () => (await pool.query(`SELECT company_name AS n, slug FROM ipos WHERE id = $1`, [KEEP])).rows[0];
    expect(await name()).toEqual({ n: 'Global Ocean Logistics India Limited', slug: 't-od254-inda' });
    const src = await pool.query(`SELECT source, previous_value FROM field_sources WHERE ipo_id = $1 AND field_name = 'companyName'`, [KEEP]);
    expect(src.rows).toEqual([{ source: 'BSE', previous_value: 'GLOBAL OCEAN LOGISTICS INDA LIMITED' }]);
    const log = (await pool.query(`SELECT id, survivor_patch->>'proof' AS proof FROM ipo_merge_log WHERE drop_ipo_id = $1`, [DROP])).rows[0];
    expect(log.proof).toBe(PROOF);
    expect(deleted).toEqual(expect.arrayContaining([getSlugRedirectKey('t-od254-india'), getSlugRedirectKey('t-od254-oldest')]));

    await repo.unmergeDuplicate(log.id, { apply: true, unmergedBy: 'od254.test' } as never);
    expect((await name()).n).toBe('GLOBAL OCEAN LOGISTICS INDA LIMITED');
  });

  it('with the flag off the rename is planned and nothing is written', async () => {
    const out = await runSlugRenames(db as never, false);
    expect(out.plan.find((d) => d.id === BRAND)).toMatchObject({ action: 'RENAME', newSlug: 'purple-style-labs-ltd' });
    expect(out.applied).toEqual([]);
  });

  it('a rename redirects the old link and clears the cached redirect of every older slug', async () => {
    deleted.length = 0;
    const repo = new IPORepository(db as never, redis);
    await repo.renameSlugWithRedirect(BRAND, 'purple-style-labs-ltd-pernia-s-pop-up-studio-ipo', 'purple-style-labs-ltd', 'SLUG_RENAME');
    const r = await pool.query(`SELECT old_slug FROM ipo_slug_redirects WHERE ipo_id = $1 ORDER BY old_slug`, [BRAND]);
    expect(r.rows.map((x) => x.old_slug)).toEqual(['purple-style-labs-ltd-pernia-s-pop-up-studio-ipo', 't-od254-purple-old']);
    expect(deleted).toContain(getSlugRedirectKey('t-od254-purple-old'));
    expect((await runSlugRenames(db as never, false)).plan.find((d) => d.id === BRAND)).toBeUndefined();
  });
});
