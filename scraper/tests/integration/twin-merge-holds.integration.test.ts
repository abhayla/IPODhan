import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import type { Pool } from 'pg';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { IPORepository, FieldSourcesRepository, DataConflictsRepository } from '@ipodhan/shared';
import { getSlugRedirectKey } from '@ipodhan/shared/cache/cache-keys';
import { DataConsolidationOrchestrator } from '../../src/services/data-consolidation-orchestrator.js';
import { planIdentityTwins, type TwinRow } from '../../src/services/identity-twin-plan.js';
import { applyTwinPairs } from '../../src/services/identity-twin-apply.js';

// Feature flags are read at import time.
vi.hoisted(() => {
  process.env.ENABLE_DATA_CONSOLIDATION = 'true';
});

/**
 * A twin merge must hold afterwards (rows E-id-twin-name-rank, E-id-newer-twin-hold, E-id-unmerge-after-rename),
 * through the real repository. Names, ISIN and dates are the Global Ocean pair read from production on 23 Dec 2026;
 * no production pair has a newer survivor, so that case reuses the same two rows with their ages swapped.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const [KEEP, DROP] = ['00000000-0000-4000-9903-0000000000a1', '00000000-0000-4000-9903-0000000000a2'];
const IDS = [KEEP, DROP];
const WRONG = 'GLOBAL OCEAN LOGISTICS INDA LIMITED';
const RIGHT = 'Global Ocean Logistics India Limited';
const PROOF = `ISIN INE1ITY01011 (recorded from BSE) is listed by BSE's scrip master as "${RIGHT}"`;

let pool: Pool;
let db: Awaited<ReturnType<typeof getTestDb>>;
const deleted: string[] = [];
const redis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async (...k: string[]) => (deleted.push(...k), k.length), keys: async () => [] } as never;
const repo = () => new IPORepository(db as never, redis);

async function cleanup() {
  await pool.query(`DELETE FROM ipo_merge_log WHERE drop_ipo_id = ANY($1::uuid[]) OR keep_ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipo_slug_redirects WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM field_sources WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipos WHERE id = ANY($1::uuid[])`, [IDS]);
}

/** KEEP carries the exchange identity; `keepCreated` decides whether it is the older or the newer row. */
async function seed(keepCreated: string, dropCreated: string) {
  await cleanup();
  await pool.query(
    `INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, close_date, listing_date, isin, cin, issue_size, created_at)
     VALUES ($1, $3, 't-hold-inda', 'IPO', 'SME', 'LISTED', '2025-12-17', '2025-12-19', '2025-12-24', 'INE1ITY01011', 'U63000MH2015PLC000001', 302000000, $5),
            ($2, $4, 't-hold-india', 'IPO', 'SME', 'LISTED', '2025-12-17', '2025-12-19', '2025-12-24', NULL, 'U63000MH2015PLC000001', NULL, $6)`,
    [KEEP, DROP, WRONG, RIGHT, keepCreated, dropCreated]
  );
}

const row = async (id: string) => (await pool.query(`SELECT company_name AS n, slug FROM ipos WHERE id = $1`, [id])).rows[0];
const redirects = async () =>
  (await pool.query(`SELECT old_slug, ipo_id FROM ipo_slug_redirects WHERE ipo_id = ANY($1::uuid[]) ORDER BY old_slug`, [IDS])).rows;
const mergeId = async () => (await pool.query(`SELECT id FROM ipo_merge_log WHERE drop_ipo_id = $1 AND unmerged_at IS NULL`, [DROP])).rows[0].id as string;

const provenMerge = () =>
  repo().mergeDuplicateInto(KEEP, DROP, {
    apply: true, mergedBy: 'hold.test', forceDifferentName: true, skipUnsourcedCarry: true, typoTwin: true, allowProd: false,
    proof: PROOF, correctedName: RIGHT,
  });

beforeAll(async () => {
  if (!DATABASE_URL) return;
  db = await getTestDb();
  pool = (db as unknown as { $client: Pool }).$client;
});
beforeEach(() => {
  deleted.length = 0;
});
afterAll(async () => {
  if (!pool) return;
  await cleanup();
  await cleanupTestDb();
});

describe.skipIf(!DATABASE_URL)('a twin merge holds', () => {
  it('the next exchange record cannot put the proven-wrong name back, and records no source for it', async () => {
    await seed('2025-12-10T00:00:00Z', '2025-12-12T00:00:00Z');
    await provenMerge();
    const orchestrator = new DataConsolidationOrchestrator(
      repo(),
      new FieldSourcesRepository(db as never, redis),
      new DataConflictsRepository(db as never, redis),
      null
    );
    await orchestrator.consolidatedUpsertIPO(
      {
        companyName: WRONG, isin: 'INE1ITY01011', segment: 'SME', offeringType: 'IPO', status: 'LISTED',
        openDate: '2025-12-17', closeDate: '2025-12-19', listingDate: '2025-12-24', lotSize: 1600,
      } as never,
      'NSE' as never,
      100
    );
    expect((await row(KEEP)).n).toBe(RIGHT);
    const src = await pool.query(`SELECT source FROM field_sources WHERE ipo_id = $1 AND field_name = 'companyName'`, [KEEP]);
    expect(src.rows).toEqual([{ source: 'BSE' }]);
    // The rest of that record still lands, so the refusal is the name alone.
    expect((await pool.query(`SELECT lot_size FROM ipos WHERE id = $1`, [KEEP])).rows[0].lot_size).toBe(1600);
    const { dropped } = await repo().updateReportingHolds(KEEP, { companyName: 'Global Ocean Logistics Inda Ltd.' });
    expect(dropped).toEqual(['companyName']);
  });

  it('refuses only the wrong spelling: "Indian" proven wrong does not refuse "India"', async () => {
    await seed('2025-12-10T00:00:00Z', '2025-12-12T00:00:00Z');
    await pool.query(`UPDATE ipos SET company_name = 'Global Ocean Logistics Indian Limited' WHERE id = $1`, [KEEP]);
    await provenMerge();
    expect((await repo().updateReportingHolds(KEEP, { companyName: 'Global Ocean Logistics India Ltd.' })).dropped).toEqual([]);
    expect((await repo().updateReportingHolds(KEEP, { companyName: 'Global Ocean Logistics Indian Ltd.' })).dropped).toEqual(['companyName']);
  });

  it('an undone merge takes the refusal with it', async () => {
    await seed('2025-12-10T00:00:00Z', '2025-12-12T00:00:00Z');
    await provenMerge();
    await repo().unmergeDuplicate(await mergeId(), { apply: true, unmergedBy: 'hold.test' });
    await repo().update(KEEP, { companyName: 'Global Ocean Logistics Inda Ltd.' });
    expect((await row(KEEP)).n).toContain('Inda');
  });

  it('a fuller row that is newer merges and takes the older link; undo gives both links back', async () => {
    await seed('2025-12-12T00:00:00Z', '2025-12-10T00:00:00Z');
    const rows = (await pool.query(
      `SELECT id, slug, cin, isin, status, segment, offering_type AS "offeringType", open_date AS "openDate",
              issue_size AS "issueSize", created_at AS "createdAt", false AS "writeBlocked" FROM ipos WHERE id = ANY($1::uuid[])`,
      [IDS]
    )).rows as TwinRow[];
    const plan = planIdentityTwins(rows, new Map(IDS.map((id) => [id, 0])));
    const notices: string[] = [];
    const out = await applyTwinPairs(plan.pairs, {
      repo: repo() as never, notify: (title) => notices.push(title), mergedBy: 'hold.test', allowProd: false,
    });
    expect(out.map((o) => o.result)).toEqual(['MERGED']);
    expect((await row(KEEP)).slug).toBe('t-hold-india');
    expect(await redirects()).toEqual([{ old_slug: 't-hold-inda', ipo_id: KEEP }]);
    expect(deleted).toEqual(expect.arrayContaining([getSlugRedirectKey('t-hold-inda'), getSlugRedirectKey('t-hold-india')]));
    expect(notices).toEqual(['IPO merged: /t-hold-inda into /t-hold-india']);

    await repo().unmergeDuplicate(await mergeId(), { apply: true, unmergedBy: 'hold.test' });
    expect((await row(KEEP)).slug).toBe('t-hold-inda');
    expect((await row(DROP)).slug).toBe('t-hold-india');
    expect(await redirects()).toEqual([]);
  });

  it('undo works after the survivor was renamed to the dropped link', async () => {
    await seed('2025-12-10T00:00:00Z', '2025-12-12T00:00:00Z');
    await provenMerge();
    await repo().renameSlugWithRedirect(KEEP, 't-hold-inda', 't-hold-india', 'SLUG_RENAME');
    deleted.length = 0;
    await repo().unmergeDuplicate(await mergeId(), { apply: true, unmergedBy: 'hold.test' });
    expect(await row(KEEP)).toEqual({ n: WRONG, slug: 't-hold-inda' });
    expect(await row(DROP)).toEqual({ n: RIGHT, slug: 't-hold-india' });
    expect(await redirects()).toEqual([]);
    expect(deleted).toEqual(expect.arrayContaining([getSlugRedirectKey('t-hold-inda'), getSlugRedirectKey('t-hold-india')]));
  });
});
