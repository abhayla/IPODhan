/**
 * Requirement 10.15: the two prospectus lists link every row to `/ipos/[slug]`, so each exchange filter
 * must keep the IPO-only, segment and hidden-row gates. Real functions against ipodhan_test.
 *
 * The `Both` filter was an unbracketed `A OR B` inside and(...): its last term returned every
 * two-exchange row, hidden IPOs and REITs included.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';
import { getMainboardProspectusDocuments } from '@/lib/services/mainboard-prospectus-service';
import { getSMEProspectusDocuments } from '@/lib/services/sme-prospectus-service';

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = 'Prospex Probe';
const BOTH = ['BSE', 'NSE'];

// [slug suffix, offering type, segment, exchanges, hidden]
const ROWS: Array<[string, string, string, string[], boolean]> = [
  ['mb-both', 'IPO', 'MAINBOARD', BOTH, false],
  ['mb-nse', 'IPO', 'MAINBOARD', ['NSE'], false],
  ['mb-bse', 'IPO', 'MAINBOARD', ['BSE'], false],
  ['mb-hidden', 'IPO', 'MAINBOARD', BOTH, true],
  ['mb-reit', 'REITS', 'MAINBOARD', BOTH, false],
  ['sme-both', 'IPO', 'SME', BOTH, false],
  ['sme-nse', 'IPO', 'SME', ['NSE'], false],
  ['sme-bse', 'IPO', 'SME', ['BSE'], false],
  ['sme-hidden', 'IPO', 'SME', BOTH, true],
  ['sme-rights', 'RIGHTS', 'SME', BOTH, false],
];
const slugOf = (suffix: string) => `prospex-probe-${suffix}`;

describe.skipIf(!DATABASE_URL)('prospectus exchange filter keeps the IPO-only and hidden-row gates', () => {
  let pool: Pool;
  const cleanup = () => pool.query(`DELETE FROM ipos WHERE slug LIKE 'prospex-probe-%'`);

  beforeAll(async () => {
    pool = createUtcPool({ connectionString: DATABASE_URL, max: 2 });
    const { rows } = await pool.query('select current_database() as d');
    if (rows[0].d !== 'ipodhan_test') throw new Error(`Refusing to run against ${rows[0].d}`);
    await cleanup();
    for (const [suffix, type, segment, exchanges, hidden] of ROWS) {
      await pool.query(
        `INSERT INTO ipos (company_name, slug, offering_type, segment, category, status, listing_exchanges, hidden_at)
         VALUES ($1, $2, $3, $4, $6, 'LISTED', $5, ${hidden ? 'now()' : 'NULL'})`,
        [`${NAME} ${suffix}`, slugOf(suffix), type, segment, JSON.stringify(exchanges), segment],
      );
    }
  });

  afterAll(async () => {
    await cleanup();
    await pool.end();
  });

  const lists = [
    ['mainboard', getMainboardProspectusDocuments, 'mb'],
    ['SME', getSMEProspectusDocuments, 'sme'],
  ] as const;

  for (const [list, read, p] of lists) {
    const cases = [
      [undefined, ['both', 'bse', 'nse']],
      ['All', ['both', 'bse', 'nse']],
      ['NSE', ['both', 'nse']],
      ['BSE', ['both', 'bse']],
      ['Both', ['both']],
    ] as const;

    for (const [exchange, expected] of cases) {
      it(`${list}, exchange=${exchange ?? 'none'}: only its visible IPO rows`, async () => {
        const result = await read({ exchange, companyName: NAME, limit: 100 });
        expect(result.data.map((row) => row.ipo.slug).sort()).toEqual(expected.map((s) => slugOf(`${p}-${s}`)));
      });
    }

    it(`${list}, exchange=Both without a search: no hidden IPO, REIT or rights row shows`, async () => {
      const result = await read({ exchange: 'Both', limit: 1000 });
      const slugs = result.data.map((row) => row.ipo.slug);
      for (const suffix of ['mb-hidden', 'mb-reit', 'sme-hidden', 'sme-rights']) {
        expect(slugs).not.toContain(slugOf(suffix));
      }
    });
  }
});
