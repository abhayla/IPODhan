/**
 * OD-313 on ipodhan_test with the REAL CANDIDATE_IPOS_SQL: `key_unasked` is true only when the row's ACTIVE
 * BSE_IPO_NO key was bound after an open RHP/PROSPECTUS row's last visit and no official offer document is held.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { CANDIDATE_IPOS_SQL } from '../../src/services/document-cycle';

const DATABASE_URL = process.env.DATABASE_URL;
const id = (n: number) => `00000000-0000-4000-9313-0000000000${String(n).padStart(2, '0')}`;
const VISIT = '2026-12-14 19:01:08';
const BOUND = '2026-12-23 12:00:00';

type Seed = { n: number; boundAt?: string; keyState?: 'ACTIVE' | 'RELEASED'; state?: string; docType?: string; doc?: string };
const SEEDS: Seed[] = [
  { n: 1, boundAt: BOUND }, // the Cloud Interiors shape
  { n: 2, boundAt: '2026-12-03 16:05:12' }, // number held at the visit
  { n: 3 }, // no key
  { n: 4, boundAt: BOUND, keyState: 'RELEASED' },
  { n: 5, boundAt: BOUND, state: 'NOT_APPLICABLE' },
  { n: 6, boundAt: BOUND, docType: 'CORRIGENDUM' },
  { n: 7, boundAt: BOUND, doc: 'https://www.bseindia.com/downloads/ipo/RHP_101220260945.zip' },
  { n: 8, boundAt: BOUND, doc: 'https://www.chittorgarh.net/reports/ipo_notes/x-prospectus.pdf' },
];

describe.skipIf(!DATABASE_URL)('OD-313: key_unasked in CANDIDATE_IPOS_SQL', () => {
  let db: Awaited<ReturnType<typeof getTestDb>>;
  const list = SEEDS.map((s) => `'${id(s.n)}'::uuid`).join(',');
  const run = async (q: string) =>
    ((await db.execute(sql.raw(q))) as unknown as { rows: Record<string, unknown>[] }).rows;
  const cleanup = async () => {
    for (const t of ['ipo_source_keys', 'document_fetch_state', 'documents']) await run(`DELETE FROM ${t} WHERE ipo_id IN (${list})`);
    await run(`DELETE FROM ipos WHERE id IN (${list})`);
  };

  beforeAll(async () => {
    db = await getTestDb();
    const [{ d }] = (await run('select current_database() as d')) as { d: string }[];
    if (d !== 'ipodhan_test') throw new Error(`Refusing to run against ${d}`);
    await cleanup();
    for (const s of SEEDS) {
      await run(`INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, close_date, listing_date, bse_ipo_no)
        VALUES ('${id(s.n)}'::uuid, 'OD313 ${s.n}', 'od313-${s.n}', 'IPO', 'SME', 'LISTED'::ipo_status, CURRENT_DATE - 70, CURRENT_DATE - 68, CURRENT_DATE - 60, ${931300 + s.n})`);
      await run(`INSERT INTO document_fetch_state (ipo_id, doc_type, state, attempts, attempted_at_stage, last_attempt_at)
        VALUES ('${id(s.n)}'::uuid, '${s.docType ?? 'RHP'}', '${s.state ?? 'BLOCKED_ALL'}'::document_fetch_status, 50, 'LISTED', '${VISIT}')`);
      if (s.boundAt) {
        const state = s.keyState ?? 'ACTIVE';
        await run(`INSERT INTO ipo_source_keys (ipo_id, source, key_type, key_value, binding_value, state, bound_via, bound_by, bound_at)
          VALUES ('${id(s.n)}'::uuid, 'BSE', 'BSE_IPO_NO', '${931300 + s.n}', ${state === 'ACTIVE' ? `'${931300 + s.n}'` : 'NULL'}, '${state}', 'KEY', 'test', '${s.boundAt}')`);
      }
      if (s.doc) {
        await run(`INSERT INTO documents (ipo_id, type, title, url, is_active) VALUES ('${id(s.n)}'::uuid, 'RHP', 'x', '${s.doc}', true)`);
      }
    }
  }, 60000);

  afterAll(async () => {
    if (db) {
      await cleanup();
      await cleanupTestDb();
    }
  });

  it('flags the late-number row and the one holding only a third-party link, and no other', async () => {
    const mine = (await run(CANDIDATE_IPOS_SQL)).filter((r) => String(r.id).includes('-9313-'));
    const flagged = mine.filter((r) => r.key_unasked === true).map((r) => r.id).sort();
    expect(flagged).toEqual([id(1), id(8)]);
    expect(Number(mine.find((r) => r.id === id(1))?.exchange_key_bound_ms)).toBe(Date.parse('2026-12-23T12:00:00Z'));
  });
});
