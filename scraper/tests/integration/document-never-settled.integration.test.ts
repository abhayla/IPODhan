/**
 * E1687 (A53 group 3), on ipodhan_test with the REAL CANDIDATE_IPOS_SQL: the `never_settled` column and the
 * in-window-first ORDER BY key. Settled = a documents row, or a fetch-state row whose chain concluded
 * (attempted_at_stage set) with a state other than WANTED / BLOCKED_ALL.
 *
 * To run (from scraper/):
 *   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ipodhan_test \
 *     npx vitest run -c vitest.integration.config.ts tests/integration/document-never-settled.integration.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { CANDIDATE_IPOS_SQL } from '../../src/services/document-cycle';

const DATABASE_URL = process.env.DATABASE_URL;
const P = '00000000-0000-4000-9187-0000000000';
const id = (n: number) => `${P}${String(n).padStart(2, '0')}`;

type Seed = { n: number; slug: string; status: string; listing: string; state?: [string, number, string | null]; doc?: boolean; docUrl?: string; inactive?: boolean; hidden?: boolean };
const OLD = "CURRENT_DATE - 60";
const NEW = "CURRENT_DATE - 3";
const SEEDS: Seed[] = [
  { n: 1, slug: 'e1687-fresh-old', status: 'LISTED', listing: OLD },
  { n: 2, slug: 'e1687-stamp-only', status: 'LISTED', listing: OLD, state: ['WANTED', 0, null] },
  { n: 3, slug: 'e1687-wanted-attempts', status: 'LISTED', listing: OLD, state: ['WANTED', 2, null] },
  { n: 4, slug: 'e1687-blocked-all', status: 'LISTED', listing: OLD, state: ['BLOCKED_ALL', 3, 'LISTED'] },
  { n: 5, slug: 'e1687-not-found', status: 'LISTED', listing: OLD, state: ['NOT_FOUND', 1, 'LISTED'] },
  { n: 6, slug: 'e1687-has-doc', status: 'LISTED', listing: OLD, doc: true },
  { n: 7, slug: 'e1687-hidden', status: 'LISTED', listing: OLD, hidden: true },
  { n: 8, slug: 'e1687-in-window', status: 'LISTED', listing: NEW },
  // E-offer-doc-official-copy: the real stored link of q-line-biotech-ltd (production, 23 Dec 2026).
  { n: 9, slug: 'e1687-third-party-doc', status: 'LISTED', listing: OLD, doc: true, docUrl: 'https://www.chittorgarh.net/reports/ipo_notes/q-line-biotech-ltd-prospectus.pdf' },
  { n: 10, slug: 'e1687-inactive-doc', status: 'LISTED', listing: OLD, doc: true, inactive: true },
];

describe.skipIf(!DATABASE_URL)('E1687: never_settled and in-window-first order in CANDIDATE_IPOS_SQL', () => {
  let db: Awaited<ReturnType<typeof getTestDb>>;
  const rowsOf = async (q: ReturnType<typeof sql.raw>) =>
    ((await db.execute(q)) as unknown as { rows: Record<string, unknown>[] }).rows;
  const ids = SEEDS.map((s) => id(s.n));

  async function cleanup() {
    const list = ids.map((i) => `'${i}'::uuid`).join(',');
    await db.execute(sql.raw(`DELETE FROM document_fetch_state WHERE ipo_id IN (${list})`));
    await db.execute(sql.raw(`DELETE FROM documents WHERE ipo_id IN (${list})`));
    await db.execute(sql.raw(`DELETE FROM ipos WHERE id IN (${list})`));
  }

  beforeAll(async () => {
    db = await getTestDb();
    const [{ d }] = (await rowsOf(sql.raw('select current_database() as d'))) as { d: string }[];
    if (d !== 'ipodhan_test') throw new Error(`Refusing to run against ${d}`);
    await cleanup();
    for (const s of SEEDS) {
      await db.execute(
        sql.raw(
          `INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, close_date, listing_date, bse_ipo_no, hidden_at, hidden_reason)
           VALUES ('${id(s.n)}'::uuid, 'E1687 ${s.slug}', '${s.slug}', 'IPO', 'SME', '${s.status}'::ipo_status, ${NEW}, ${NEW}, ${s.listing}, ${900000 + s.n}, ${s.hidden ? 'now()' : 'NULL'}, ${s.hidden ? "'test'" : 'NULL'})`,
        ),
      );
      if (s.state) {
        await db.execute(
          sql.raw(
            `INSERT INTO document_fetch_state (ipo_id, doc_type, state, attempts, attempted_at_stage)
             VALUES ('${id(s.n)}'::uuid, 'RHP', '${s.state[0]}'::document_fetch_status, ${s.state[1]}, ${s.state[2] === null ? 'NULL' : `'${s.state[2]}'`})`,
          ),
        );
      }
      if (s.doc) {
        await db.execute(
          sql.raw(`INSERT INTO documents (ipo_id, type, title, url, is_active) VALUES ('${id(s.n)}'::uuid, 'RHP', 'x', '${s.docUrl ?? `https://example.test/${s.n}.pdf`}', ${s.inactive ? 'false' : 'true'})`),
        );
      }
    }
  }, 60000);

  afterAll(async () => {
    if (db) {
      await cleanup();
      await cleanupTestDb();
    }
  });

  it('flags exactly the rows with no document and no concluded fetch outcome', async () => {
    const rows = await rowsOf(sql.raw(CANDIDATE_IPOS_SQL));
    const mine = new Map(rows.filter((r: { id: string }) => ids.includes(r.id)).map((r: { id: string; never_settled: boolean }) => [r.id, r.never_settled]));
    expect(mine.get(id(1))).toBe(true);
    expect(mine.get(id(2))).toBe(true);
    expect(mine.get(id(3))).toBe(true);
    expect(mine.get(id(4))).toBe(true);
    expect(mine.get(id(5))).toBe(false);
    expect(mine.get(id(6))).toBe(false);
    expect(mine.has(id(7))).toBe(false);
  });

  it('does not count a hidden third-party link or a retired document as holding one', async () => {
    const rows = await rowsOf(sql.raw(CANDIDATE_IPOS_SQL));
    const mine = new Map(rows.filter((r: { id: string }) => ids.includes(r.id)).map((r: { id: string; never_settled: boolean }) => [r.id, r.never_settled]));
    expect(mine.get(id(9))).toBe(true);
    expect(mine.get(id(10))).toBe(true);
  });

  it('orders an in-window LISTED row before every old LISTED row', async () => {
    const rows = await rowsOf(sql.raw(CANDIDATE_IPOS_SQL));
    const order = rows.map((r: { id: string }) => r.id).filter((i: string) => ids.includes(i));
    const inWindow = order.indexOf(id(8));
    for (const n of [1, 2, 3, 4, 5, 6]) expect(inWindow).toBeLessThan(order.indexOf(id(n)));
  });
});
