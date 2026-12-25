// implements: OD-344 — which linked final documents the night job picks, on real Postgres.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { inArray, sql } from 'drizzle-orm';
// Relative imports, not the `@ipodhan/shared` alias (see rhp-promoters-peers-persist.integration.test.ts).
import * as schema from '../../../packages/shared/src/db/schema';
import { LINKED_FINAL_DOCS_SQL } from '../../src/services/linked-final-doc-wake.js';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const DATABASE_URL = process.env.DATABASE_URL;
const pool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });
const id = (n: number) => `00000000-0000-4000-8000-00000d32100${n}`;
const IDS = [1, 2, 3, 4].map(id);

describe.skipIf(!DATABASE_URL)('OD-344 queue on real Postgres', () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const clear = () => db.delete(schema.ipos).where(inArray(schema.ipos.id, IDS));
  const ipo = (n: number, status: string, listedDaysAgo: number) =>
    db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, status, segment, offering_type, listing_date)
      VALUES (${id(n)}, ${`OD321 Test ${n}`}, ${`od321-test-${n}`}, ${status}, 'SME', 'IPO', CURRENT_DATE - ${listedDaysAgo}::int)`);
  const doc = (n: number, type: string, extractedAt: string | null, path = 'a') =>
    db.insert(schema.documents).values({
      ipoId: id(n),
      type: type as 'RHP',
      title: 't',
      url: `https://nsearchives.nseindia.com/od321/${n}-${type}-${path}.pdf`,
      exchange: 'NSE',
      extractionStatus: extractedAt ? 'COMPLETED' : 'PENDING',
      extractedAt: extractedAt ? new Date(extractedAt) : null,
    });

  beforeAll(() => {
    db = drizzle(pool, { schema });
  });
  beforeEach(clear);
  afterAll(async () => {
    await clear();
    await pool.end();
  });

  it('takes only listed IPOs past the live window with no final document read', async () => {
    await ipo(1, 'LISTED', 60);
    await doc(1, 'PROSPECTUS', null);
    await doc(1, 'DRHP', '2026-01-01T00:00:00Z'); // a read draft is not a read final document
    await ipo(2, 'LISTED', 60);
    await doc(2, 'RHP', '2026-01-01T00:00:00Z');
    await doc(2, 'PROSPECTUS', null); // its RHP was read
    await ipo(3, 'LISTED', 3);
    await doc(3, 'PROSPECTUS', null); // still the live window's work
    await ipo(4, 'CLOSED', 60);
    await doc(4, 'PROSPECTUS', null);

    const rows = (await db.execute(sql.raw(LINKED_FINAL_DOCS_SQL))).rows as Array<{ ipoId: string; type: string }>;
    expect(rows.filter((r) => IDS.includes(r.ipoId)).map((r) => [r.ipoId, r.type])).toEqual([[id(1), 'PROSPECTUS']]);
  });
});
