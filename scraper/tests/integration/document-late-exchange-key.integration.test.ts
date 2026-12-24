/**
 * OD-313 on ipodhan_test with the REAL CANDIDATE_IPOS_SQL: `bse_unasked` is true only when the IPO holds its BSE
 * number, an open RHP/PROSPECTUS row's last visit never got BSE's record, and no official offer document is held.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { CANDIDATE_IPOS_SQL } from '../../src/services/document-cycle';

const DATABASE_URL = process.env.DATABASE_URL;
const id = (n: number) => `00000000-0000-4000-9313-0000000000${String(n).padStart(2, '0')}`;
const VISIT = '2026-12-14 19:01:08';
const NOT_ON_BOARD = '[{"source":"BSE","http":200,"ms":0,"outcome":"not_on_board"}]';
const FAILED_WITH_NUMBER = '[{"source":"CHAIN","http":0,"ms":0,"outcome":"bse_unanswered: 1"}]';
const ANSWERED = '[{"source":"BSE","http":200,"ms":9,"outcome":"ok","url":"https://api.bseindia.com/x"}]';

type Seed = { n: number; noNumber?: boolean; log?: string; state?: string; docType?: string; doc?: string };
const SEEDS: Seed[] = [
  { n: 1, log: NOT_ON_BOARD }, // the Cloud Interiors shape
  { n: 2, log: ANSWERED },
  { n: 3, log: NOT_ON_BOARD, noNumber: true }, // meta-tech: key bound, column still empty
  { n: 4, log: FAILED_WITH_NUMBER },
  { n: 5, log: NOT_ON_BOARD, state: 'NOT_APPLICABLE' },
  { n: 6, log: NOT_ON_BOARD, docType: 'CORRIGENDUM' },
  { n: 7, log: NOT_ON_BOARD, doc: 'https://www.bseindia.com/downloads/ipo/RHP_101220260945.zip' },
  { n: 8, log: NOT_ON_BOARD, doc: 'https://www.chittorgarh.net/reports/ipo_notes/x-prospectus.pdf' },
  { n: 9 }, // no log at all
];

describe.skipIf(!DATABASE_URL)('OD-313: bse_unasked in CANDIDATE_IPOS_SQL', () => {
  let db: Awaited<ReturnType<typeof getTestDb>>;
  const list = SEEDS.map((s) => `'${id(s.n)}'::uuid`).join(',');
  const run = async (q: string) =>
    ((await db.execute(sql.raw(q))) as unknown as { rows: Record<string, unknown>[] }).rows;
  const cleanup = async () => {
    for (const t of ['document_fetch_state', 'documents']) await run(`DELETE FROM ${t} WHERE ipo_id IN (${list})`);
    await run(`DELETE FROM ipos WHERE id IN (${list})`);
  };

  beforeAll(async () => {
    db = await getTestDb();
    const [{ d }] = (await run('select current_database() as d')) as { d: string }[];
    if (d !== 'ipodhan_test') throw new Error(`Refusing to run against ${d}`);
    await cleanup();
    for (const s of SEEDS) {
      await run(`INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, close_date, listing_date, bse_ipo_no)
        VALUES ('${id(s.n)}'::uuid, 'OD313 ${s.n}', 'od313-${s.n}', 'IPO', 'SME', 'LISTED'::ipo_status, CURRENT_DATE - 70, CURRENT_DATE - 68, CURRENT_DATE - 60, ${s.noNumber ? 'NULL' : 931300 + s.n})`);
      await run(`INSERT INTO document_fetch_state (ipo_id, doc_type, state, attempts, attempted_at_stage, last_attempt_at, last_attempt)
        VALUES ('${id(s.n)}'::uuid, '${s.docType ?? 'RHP'}', '${s.state ?? 'BLOCKED_ALL'}'::document_fetch_status, 50, 'LISTED', '${VISIT}', ${s.log ? `'${s.log}'` : 'NULL'})`);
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

  it('flags the never-answered rows that hold a number and no official document, and no other', async () => {
    const mine = (await run(CANDIDATE_IPOS_SQL)).filter((r) => String(r.id).includes('-9313-'));
    const flagged = mine.filter((r) => r.bse_unasked === true).map((r) => r.id).sort();
    expect(flagged).toEqual([id(1), id(4), id(8)]);
  });
});
