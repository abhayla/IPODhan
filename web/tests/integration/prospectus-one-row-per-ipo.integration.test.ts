/**
 * Requirement 10.15 (row E-sme-prospectus-pages-repeat): the prospectus lists show each IPO once,
 * count IPOs, and lose none between pages. The page was cut over the ipos-to-documents join, so an
 * IPO with two documents took two places. Real functions against ipodhan_test.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';
import { getMainboardProspectusDocuments } from '@/lib/services/mainboard-prospectus-service';
import { getSMEProspectusDocuments } from '@/lib/services/sme-prospectus-service';

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = 'Prospage Probe';
const SUFFIXES = ['a', 'b', 'c', 'd', 'e'];

describe.skipIf(!DATABASE_URL)('prospectus lists page over IPOs, not documents', () => {
  let pool: Pool;
  const cleanup = () => pool.query(`DELETE FROM ipos WHERE slug LIKE 'prospage-probe-%'`);

  beforeAll(async () => {
    pool = createUtcPool({ connectionString: DATABASE_URL, max: 2 });
    const { rows } = await pool.query('select current_database() as d');
    if (rows[0].d !== 'ipodhan_test') throw new Error(`Refusing to run against ${rows[0].d}`);
    await cleanup();
    for (const segment of ['MAINBOARD', 'SME']) {
      for (const suffix of SUFFIXES) {
        const slug = `prospage-probe-${segment.toLowerCase()}-${suffix}`;
        const inserted = await pool.query(
          `INSERT INTO ipos (company_name, slug, offering_type, segment, category, status, listing_exchanges)
           VALUES ($1, $2, 'IPO', $3, $4, 'LISTED', '["NSE"]') RETURNING id`,
          [`${NAME} ${segment} ${suffix}`, slug, segment, segment],
        );
        // "e" has no document at all and must still be listed.
        if (suffix === 'e') continue;
        for (const type of ['DRHP', 'RHP']) {
          await pool.query(
            `INSERT INTO documents (ipo_id, type, title, url) VALUES ($1, $2, $3, $4)`,
            [inserted.rows[0].id, type, `${type} ${suffix}`, `https://www.sebi.gov.in/${slug}-${type}.pdf`],
          );
        }
      }
    }
  });

  afterAll(async () => {
    await cleanup();
    await pool.end();
  });

  const lists = [
    ['mainboard', 'MAINBOARD', getMainboardProspectusDocuments],
    ['SME', 'SME', getSMEProspectusDocuments],
  ] as const;

  for (const [list, segment, read] of lists) {
    it(`${list}: each IPO once with both documents, across all pages, with the true total`, async () => {
      const seen: string[] = [];
      const filters = { companyName: `${NAME} ${segment}`, limit: 2 };
      for (let page = 1; page <= 3; page++) {
        const result = await read({ ...filters, page });
        expect(result.total).toBe(5);
        expect(result.data).toHaveLength(page === 3 ? 1 : 2);
        expect(result.hasMore).toBe(page < 3);
        for (const row of result.data) {
          const suffix = row.ipo.slug.slice(-1);
          seen.push(suffix);
          expect(row.drhpDocument?.title ?? null).toBe(suffix === 'e' ? null : `DRHP ${suffix}`);
          expect(row.rhpDocument?.title ?? null).toBe(suffix === 'e' ? null : `RHP ${suffix}`);
        }
      }
      expect(seen).toEqual(SUFFIXES);

      const past = await read({ ...filters, page: 4 });
      expect(past.data).toEqual([]);
      expect(past.total).toBe(5);
    });
  }
});
