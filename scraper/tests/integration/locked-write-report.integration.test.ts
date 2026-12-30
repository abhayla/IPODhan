/**
 * Requirement 8.2 end to end on a real database: a forced write over an admin value is recorded by the
 * guard, listed once in the daily admin digest, pruned after the retention time, and a merge undo records
 * nothing.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { IPORepository } from '@ipodhan/shared';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runAdminDigest, type AdminDigestDeps } from '../../src/services/admin-alerts.js';
import { dbLockedWriteLoader, pruneLockedWrites, LOCKED_WRITE_RETENTION_DAYS } from '../../src/services/locked-write-report.js';

const DATABASE_URL = process.env.DATABASE_URL;
const id = (n: number) => `00000000-0000-4000-9908-0000000000${String(n).padStart(2, '0')}`;
const TYPES = [
  { id: id(1), name: 'Guardmain Industries Limited', slug: 't-82-mainboard', segment: 'MAINBOARD', exchanges: '["NSE","BSE"]' },
  { id: id(2), name: 'Guardnse Systems Limited', slug: 't-82-nse-sme', segment: 'SME', exchanges: '["NSE"]' },
  { id: id(3), name: 'Guardbse Foods Limited', slug: 't-82-bse-sme', segment: 'SME', exchanges: '["BSE"]' },
];
const [KEEP, DROP] = [id(4), id(5)];
const IDS = [...TYPES.map((t) => t.id), KEEP, DROP];

let db: Awaited<ReturnType<typeof getTestDb>>;
let pool: Pool;
const redis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [] } as never;

async function cleanup() {
  await pool.query(`DELETE FROM locked_write_attempts WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM field_protection_metadata WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipo_merge_log WHERE drop_ipo_id = ANY($1::uuid[]) OR keep_ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipo_slug_redirects WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM field_sources WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipos WHERE id = ANY($1::uuid[])`, [IDS]);
}

const hold = (ipoId: string, field: string) =>
  pool.query(
    `INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected) VALUES ($1, 'ipos', $2, true)`,
    [ipoId, field]
  );
const recorded = async (ids: string[]) =>
  (await pool.query(`SELECT ipo_id, field_name FROM locked_write_attempts WHERE ipo_id = ANY($1::uuid[]) ORDER BY id`, [ids])).rows;

/** The digest's real run, with its Redis pieces held in memory. */
function digest() {
  let sentIds = new Set<string>();
  let lastSent: Date | null = null;
  const bodies: string[] = [];
  const load = dbLockedWriteLoader(db as never);
  const run = async (day: number) => {
    const deps: AdminDigestDeps = {
      // Tomorrow 09:00 IST or later, so the day's digest is due.
      now: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + day, 4, 0)),
      env: 'test',
      isClaimed: async () => false,
      claim: async () => {},
      send: async (_s, title, opts) => {
        bodies.push(`${title}\n${opts.body}`);
        return { sent: true } as never;
      },
      loadQueueCounts: async () => [],
      loadEvents: async () => [],
      // Every record since the test began, so only the id list can keep one out of a second message.
      loadAuditEvents: async () => (await load(new Date(Date.now() - 3600_000))).filter((e) => IDS.includes(e.ipoId)),
      sentAuditIds: async () => sentIds,
      markSentAuditIds: async (ids) => void (sentIds = new Set(ids)),
      lastSentAt: async () => lastSent,
      markSent: async (at) => void (lastSent = at),
    };
    await runAdminDigest(deps);
    return bodies.at(-1)!;
  };
  return { run };
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  db = await getTestDb();
  pool = (db as unknown as { $client: Pool }).$client;
  await cleanup();
  for (const t of TYPES) {
    await pool.query(
      `INSERT INTO ipos (id, company_name, slug, offering_type, segment, listing_exchanges, status, open_date, close_date)
       VALUES ($1, $2, $3, 'IPO', $4, $5, 'OPEN', '2026-12-28', '2026-12-30')`,
      [t.id, t.name, t.slug, t.segment, t.exchanges]
    );
  }
});
afterAll(async () => {
  if (!pool) return;
  await cleanup();
  await cleanupTestDb();
});

describe.skipIf(!DATABASE_URL)('writes over admin values reach the daily digest (requirement 8.2)', () => {
  it('nothing recorded: the digest has no part for it', async () => {
    const body = await digest().run(1);
    expect(body).not.toContain('over an admin value');
    expect(body).not.toContain('write(s) over admin values');
  });

  it('one forced write per IPO type is listed once, with IPO, field, writer and time', async () => {
    for (const t of TYPES) {
      await hold(t.id, 'closeDate');
      await pool.query(`UPDATE ipos SET close_date = '2027-01-02' WHERE id = $1`, [t.id]);
    }
    const d = digest();
    const first = await d.run(1);
    for (const t of TYPES) {
      const lines = first.split('\n').filter((l) => l.startsWith(`- ${t.name} (OPEN): ipos.closeDate changed by `));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/, \d{1,2} \w{3},? \d\d:\d\d IST, 2026-12-30 -> 2027-01-02 - .*\/ipos\/t-82-/);
    }
    expect(first).toContain('Written over an admin value (3):');
    expect(first).toContain('3 write(s) over admin values');
    const second = await d.run(2);
    expect(second).not.toContain('over an admin value');
  });

  it('a merge records what it really writes over a held value; its undo records nothing', async () => {
    await pool.query(
      `INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, close_date, listing_date, cin, isin, face_value, created_at)
       VALUES ($1, 'Guardmerge Logistics Limited', 't-82-merge-a', 'IPO', 'SME', 'LISTED', '2025-12-17', '2025-12-19', '2025-12-24', 'U63000MH2015PLC000082', 'INE000T08201', NULL, '2025-12-10'),
              ($2, 'Guardmerge Logistics Ltd', 't-82-merge-b', 'IPO', 'SME', 'LISTED', '2025-12-17', '2025-12-19', '2025-12-24', 'U63000MH2015PLC000082', NULL, 10, '2025-12-12')`,
      [KEEP, DROP]
    );
    await hold(KEEP, 'faceValue');
    const repo = new IPORepository(db as never, redis);
    await repo.mergeDuplicateInto(KEEP, DROP, { apply: true, mergedBy: 'lock.test', forceDifferentName: true, allowProd: false });
    expect(await recorded([KEEP, DROP])).toEqual([{ ipo_id: KEEP, field_name: 'faceValue' }]);

    const mergeId = (await pool.query(`SELECT id FROM ipo_merge_log WHERE drop_ipo_id = $1`, [DROP])).rows[0].id as string;
    await repo.unmergeDuplicate(mergeId, { apply: true, unmergedBy: 'lock.test' });
    expect((await pool.query(`SELECT face_value FROM ipos WHERE id = $1`, [KEEP])).rows[0].face_value).toBeNull();
    expect(await recorded([KEEP, DROP])).toHaveLength(1);
  });

  it('a row table keeps the row key, so two peers are two lines', async () => {
    await pool.query(
      `INSERT INTO locked_write_attempts (ipo_id, table_name, field_name, old_value, new_value, mode)
       VALUES ($1, 'peer_companies:acme', 'peRatio', '1', '2', 'log'), ($1, 'peer_companies:bharat', 'peRatio', '3', '4', 'log')`,
      [TYPES[0].id]
    );
    const events = (await dbLockedWriteLoader(db as never)(new Date(0))).filter((e) => e.ipoId === TYPES[0].id && e.field === 'peer_companies.peRatio');
    expect(events.map((e) => [e.rowKey, e.change])).toEqual([
      ['acme', { from: '1', to: '2' }],
      ['bharat', { from: '3', to: '4' }],
    ]);
  });

  it('records older than the retention time are deleted, newer ones stay', async () => {
    await pool.query(`DELETE FROM locked_write_attempts WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
    for (const [n, age] of [[0, LOCKED_WRITE_RETENTION_DAYS + 1], [1, LOCKED_WRITE_RETENTION_DAYS - 1]]) {
      await pool.query(
        `INSERT INTO locked_write_attempts (ipo_id, table_name, field_name, mode, created_at)
         VALUES ($1, 'ipos', 'closeDate', 'log', now() - make_interval(days => $2::int))`,
        [TYPES[n].id, age]
      );
    }
    expect(await pruneLockedWrites(db as never)).toBeGreaterThanOrEqual(1);
    expect(await recorded(IDS)).toEqual([{ ipo_id: TYPES[1].id, field_name: 'closeDate' }]);
  });
});
