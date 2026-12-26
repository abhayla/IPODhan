import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runCorrection, type Correction } from '../../src/services/admin-correction-apply';

/**
 * The manual correction on real Postgres. Run:
 * DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/correct-field.integration.test.ts
 */
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (t: ReturnType<typeof sql>) => ((await db.execute(t)) as { rows: any[] }).rows;
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'xcf-%'`);

async function seed(slug: string) {
  await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, segment, price_range_min, price_range_max, face_value, lot_size, issue_size)
    VALUES (${slug}, ${slug}, 'LISTED', 'IPO', 'SME', 10, 10, 10, 1000, 453000000)`);
}
const ask = (slug: string, field: string, expected: string, value: string, extra: Partial<Correction> = {}): Correction => ({
  slug, field, expected, value, evidence: 'https://www.bseindia.com/notice', actor: { name: 'github:tester', adminId: 'github:tester' }, ...extra,
});
const stored = (slug: string) => q(sql`SELECT price_range_min::int AS min, price_range_max::int AS max, issue_size AS size FROM ipos WHERE slug = ${slug}`);
const trail = (slug: string) => q(sql`SELECT f.field_name AS field, f.source::text AS source, f.previous_value AS previous
  FROM field_sources f JOIN ipos i ON i.id = f.ipo_id WHERE i.slug = ${slug} ORDER BY f.field_name`);

describe.skipIf(!process.env.DATABASE_URL)('manual field correction on real Postgres', () => {
  beforeAll(async () => { db = await getTestDb(); await cleanup(); });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('writes nothing on a dry run or a wrong expected value', async () => {
    await seed('xcf-dry');
    expect((await runCorrection(db as never, ask('xcf-dry', 'price_band', '10-10', '55-55'), false)).kind).toBe('PLANNED');
    expect((await runCorrection(db as never, ask('xcf-dry', 'price_band', '11-11', '55-55'), true)).kind).toBe('REFUSED');
    expect(await stored('xcf-dry')).toMatchObject([{ min: 10, max: 10 }]);
    expect(await trail('xcf-dry')).toEqual([]);
  });

  it('writes a band as ADMIN with provenance, a hold and the previous value', async () => {
    await seed('xcf-band');
    expect((await runCorrection(db as never, ask('xcf-band', 'price_band', '10-10', '55-55'), true)).kind).toBe('WRITTEN');
    expect(await stored('xcf-band')).toMatchObject([{ min: 55, max: 55 }]);
    expect(await trail('xcf-band')).toEqual([
      { field: 'priceRangeMax', source: 'ADMIN', previous: '10' },
      { field: 'priceRangeMin', source: 'ADMIN', previous: '10' },
    ]);
  });

  it('blanks a wrong value with a reason', async () => {
    await seed('xcf-blank');
    const c = ask('xcf-blank', 'issue_size', '453000000', 'blank', { reason: 'rights issue figure' });
    expect((await runCorrection(db as never, c, true)).kind).toBe('WRITTEN');
    expect(await stored('xcf-blank')).toMatchObject([{ size: null }]);
    expect(await trail('xcf-blank')).toMatchObject([{ field: 'issueSize', source: 'ADMIN' }]);
  });

  it('passes the write checks for the three real price errors and the Maruti lot and size', async () => {
    const run = async (slug: string, row: [number, number, number, string], steps: Array<[string, string, string, string?]>) => {
      const [band, lot, size, opened] = row;
      const id = (await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, segment, price_range_min, price_range_max, face_value, lot_size, issue_size, open_date, close_date, listing_date)
        VALUES (${slug}, ${slug}, 'LISTED', 'IPO', 'SME', ${band}, ${band}, 10, ${lot}, ${size}, ${opened}::date, ${opened}::date + 5, ${opened}::date + 14) RETURNING id`))[0].id;
      for (const [field, expected, value, shares] of steps) {
        const out = await runCorrection(db as never, ask(slug, field, expected, value, { shares }), true);
        expect(out, `${slug} ${field}`).toMatchObject({ kind: 'WRITTEN' });
      }
      return id;
    };
    await run('xcf-maruti', [10, 1000, 453000000, '2022-02-03'], [
      ['price_band', '10-10', '55-55'], ['lot_size', '1000', '2000'], ['issue_size', '453000000', '110000000', '2000000'],
    ]);
    await run('xcf-ocean', [74, 1600, 288540800, '2025-12-16'], [['price_band', '74-74', '74-78']]);
    await run('xcf-netpix', [32, 4000, 30000000, '2020-11-18'], [['price_band', '32-32', '30-30']]);
    expect(await stored('xcf-maruti')).toMatchObject([{ min: 55, max: 55 }]);
    expect(await stored('xcf-ocean')).toMatchObject([{ min: 74, max: 78 }]);
    expect(await stored('xcf-netpix')).toMatchObject([{ min: 30, max: 30 }]);
  });

  it('corrects the issue price on listing_performance', async () => {
    await seed('xcf-issue');
    const id = (await q(sql`SELECT id FROM ipos WHERE slug = 'xcf-issue'`))[0].id;
    await q(sql`UPDATE ipos SET price_range_min = 104, price_range_max = 111 WHERE id = ${id}`);
    await q(sql`INSERT INTO listing_performance (ipo_id, company_name, listing_date, issue_price) VALUES (${id}, 'xcf-issue', '2025-01-01', 104)`);
    expect((await runCorrection(db as never, ask('xcf-issue', 'issue_price', '104', '110'), true)).kind).toBe('WRITTEN');
    expect(await q(sql`SELECT issue_price::int AS p FROM listing_performance WHERE ipo_id = ${id}`)).toEqual([{ p: 110 }]);
  });

  it('corrects one year of total income on financial_data as ADMIN with the previous value', async () => {
    await seed('xcf-fy');
    const id = (await q(sql`SELECT id FROM ipos WHERE slug = 'xcf-fy'`))[0].id;
    await q(sql`INSERT INTO financial_data (ipo_id, total_income_fy2023, total_income_fy2024) VALUES (${id}, 9.97, 41.77)`);
    const c = ask('xcf-fy', 'total_income_fy2023', '9.97', '29.97');
    expect((await runCorrection(db as never, c, false)).kind).toBe('PLANNED');
    expect(await runCorrection(db as never, c, true)).toMatchObject({ kind: 'WRITTEN' });
    expect(await q(sql`SELECT total_income_fy2023 AS a, total_income_fy2024 AS b FROM financial_data WHERE ipo_id = ${id}`))
      .toEqual([{ a: '29.97', b: '41.77' }]);
    expect(await trail('xcf-fy')).toEqual([{ field: 'totalIncomeFy2023', source: 'ADMIN', previous: '9.97' }]);
  });

  it('sets a status to WITHDRAWN only, as ADMIN, on an official notice (OD-388)', async () => {
    await seed('xcf-wd');
    expect((await runCorrection(db as never, ask('xcf-wd', 'status', 'LISTED', 'CLOSED'), true)).kind).toBe('REFUSED');
    expect((await runCorrection(db as never, ask('xcf-wd', 'status', 'CLOSED', 'WITHDRAWN'), true)).kind).toBe('REFUSED');
    expect((await runCorrection(db as never, ask('xcf-wd', 'status', 'LISTED', 'WITHDRAWN'), true)).kind).toBe('WRITTEN');
    expect(await q(sql`SELECT status::text AS status FROM ipos WHERE slug = 'xcf-wd'`)).toEqual([{ status: 'WITHDRAWN' }]);
    expect(await trail('xcf-wd')).toEqual([{ field: 'status', source: 'ADMIN', previous: 'LISTED' }]);
  });
});

