import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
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
  slug, field, expected, value, evidence: 'https://www.bseindia.com/notice', actor: { name: 'github:tester', adminId: 'github:tester' },
  // The seeded rows are old listed ones, so the write tests run under the written exception.
  causeRow: 'E-c21', noFixReason: 'the fix is not built yet', exception: 'coordinator allows this old row', ...extra,
});
const stored = (slug: string) => q(sql`SELECT price_range_min::int AS min, price_range_max::int AS max, issue_size AS size FROM ipos WHERE slug = ${slug}`);
const trail = (slug: string) => q(sql`SELECT f.field_name AS field, f.source::text AS source, f.previous_value AS previous
  FROM field_sources f JOIN ipos i ON i.id = f.ipo_id WHERE i.slug = ${slug} ORDER BY f.field_name`);

const SEGMENTS = [['mainboard', 'MAINBOARD', 'NSE'], ['nse-sme', 'SME', 'NSE'], ['bse-sme', 'SME', 'BSE']];
const addDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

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

  it('writes a postponement: status and timetable dates as held ADMIN values', async () => {
    await seed('xcf-post');
    const id = (await q(sql`SELECT id FROM ipos WHERE slug = 'xcf-post'`))[0].id;
    await q(sql`UPDATE ipos SET status = 'UPCOMING' WHERE id = ${id}`);
    await q(sql`INSERT INTO ipo_details (ipo_id, data_source, initiation_of_refunds_date) VALUES (${id}, 'NSE', '2027-01-01')`);
    const why = { reason: 'issue postponed' };
    expect(await runCorrection(db as never, ask('xcf-post', 'status', 'UPCOMING', 'POSTPONED'), true)).toMatchObject({ kind: 'WRITTEN' });
    expect(await runCorrection(db as never, ask('xcf-post', 'refund_date', '2027-01-01', 'blank', why), true)).toMatchObject({ kind: 'WRITTEN' });
    expect(await q(sql`SELECT i.status::text AS status, d.initiation_of_refunds_date AS refund FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id WHERE i.id = ${id}`))
      .toEqual([{ status: 'POSTPONED', refund: null }]);
    expect(await trail('xcf-post')).toMatchObject([{ field: 'initiationOfRefundsDate', source: 'ADMIN' }, { field: 'status', source: 'ADMIN', previous: 'UPCOMING' }]);
    expect(await q(sql`SELECT field_name AS f FROM field_protection_metadata WHERE ipo_id = ${id} AND is_protected ORDER BY 1`))
      .toEqual([{ f: 'initiationOfRefundsDate' }, { f: 'status' }]);
  });

  it('writes the offer split', async () => {
    await seed('xcf-ofs');
    const id = (await q(sql`SELECT id FROM ipos WHERE slug = 'xcf-ofs'`))[0].id;
    await q(sql`INSERT INTO ipo_details (ipo_id, data_source, fresh_issue, ofs_issue) VALUES (${id}, 'NSE', 353000000, 99000000)`);
    for (const [field, expected, value] of [['ofs_issue', '99000000', '100000000']]) {
      expect(await runCorrection(db as never, ask('xcf-ofs', field, expected, value), true), field).toMatchObject({ kind: 'WRITTEN' });
    }
    expect(await q(sql`SELECT ofs_issue AS ofs, fresh_issue AS fresh FROM ipo_details WHERE ipo_id = ${id}`))
      .toEqual([{ ofs: '100000000.00', fresh: '353000000.00' }]);
  });

  it.each(SEGMENTS)(
    'corrects an open %s IPO with a cause row, keeps proof and row on the audit list, and refuses the rest',
    async (type, segment, exchange) => {
      const slug = `xcf-open-${type}`;
      const today = istDayIso();
      await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, segment, listing_exchanges, price_range_min, price_range_max, face_value, lot_size, issue_size, open_date, close_date)
        VALUES (${slug}, ${slug}, 'OPEN', 'IPO', ${segment}, ${JSON.stringify([exchange])}::jsonb, 100, 105, 10, 140, 1050000000, ${today}::date, ${today}::date + 2)`);
      const open = ask(slug, 'lot_size', '140', '142', { exception: undefined });

      expect(await runCorrection(db as never, { ...open, causeRow: '' }, false)).toMatchObject({ kind: 'REFUSED', reason: expect.stringMatching(/cause/) });
      expect(await runCorrection(db as never, { ...open, causeRow: '' }, true)).toMatchObject({ kind: 'REFUSED', reason: expect.stringMatching(/cause/) });
      expect(await runCorrection(db as never, ask(slug, 'profit_fy2024', 'blank', '4', { exception: undefined }), true))
        .toMatchObject({ kind: 'REFUSED', reason: expect.stringMatching(/not a value people act on/) });
      expect(await trail(slug)).toEqual([]);

      expect(await runCorrection(db as never, open, true)).toMatchObject({ kind: 'WRITTEN' });
      expect(await q(sql`SELECT a.old_value AS old, a.new_value AS new, a.details->>'evidence' AS evidence, a.details->>'causeRow' AS row,
          a.details->>'noFixReason' AS why, a.details->>'exception' AS exception
        FROM audit_logs a JOIN ipos i ON i.id = a.ipo_id WHERE i.slug = ${slug}`)).toEqual([
        { old: '140', new: '142', evidence: 'https://www.bseindia.com/notice', row: 'E-c21', why: 'the fix is not built yet', exception: null },
      ]);
    },
  );

  const rowState = async (slug: string) => ({
    ipo: await q(sql`SELECT to_jsonb(i) AS r FROM ipos i WHERE i.slug = ${slug}`),
    details: await q(sql`SELECT to_jsonb(d) AS r FROM ipo_details d JOIN ipos i ON i.id = d.ipo_id WHERE i.slug = ${slug}`),
    sources: await trail(slug),
    holds: await q(sql`SELECT p.field_name FROM field_protection_metadata p JOIN ipos i ON i.id = p.ipo_id WHERE i.slug = ${slug}`),
    audit: await q(sql`SELECT a.field_name FROM audit_logs a JOIN ipos i ON i.id = a.ipo_id WHERE i.slug = ${slug}`),
  });

  describe.each(SEGMENTS)('a dry run on an open %s IPO answers like the apply', (type, segment, exchange) => {
    async function seedOpen(slug: string, min: number | null, max: number | null, lot: number) {
      const today = istDayIso();
      const id = (await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, segment, listing_exchanges, price_range_min, price_range_max, lot_size, open_date, close_date, allotment_date)
        VALUES (${slug}, ${slug}, 'OPEN', 'IPO', ${segment}, ${JSON.stringify([exchange])}::jsonb, ${min}, ${max}, ${lot}, ${today}::date, ${today}::date + 2, ${today}::date + 5) RETURNING id`))[0].id;
      await q(sql`INSERT INTO ipo_details (ipo_id, data_source) VALUES (${id}, 'NSE')`);
    }
    /** The same refusal from both modes, and neither leaves a trace. */
    async function refusedAlike(slug: string, c: Correction, reason: RegExp) {
      const before = await rowState(slug);
      const dry = await runCorrection(db as never, c, false);
      const applied = await runCorrection(db as never, c, true);
      expect(dry).toMatchObject({ kind: 'REFUSED', reason: expect.stringMatching(reason) });
      expect(applied).toEqual(dry);
      expect(await rowState(slug)).toEqual(before);
    }
    const open = (slug: string, field: string, expected: string, value: string, extra: Partial<Correction> = {}) =>
      ask(slug, field, expected, value, { exception: undefined, ...extra });

    it('refuses a lot the field check rejects', async () => {
      const slug = `xcf-lot7-${type}`;
      await seedOpen(slug, 1000, 1050, 14);
      await refusedAlike(slug, open(slug, 'lot_size', '14', '7'), /below minimum threshold/);
    });

    it('refuses a hidden IPO', async () => {
      const slug = `xcf-hidden-${type}`;
      await seedOpen(slug, 90, 100, 150);
      await q(sql`UPDATE ipos SET hidden_at = now() WHERE slug = ${slug}`);
      await refusedAlike(slug, open(slug, 'price_band', '90-100', '92-105'), /HIDDEN/);
    });

    it('refuses an unknown slug', async () => {
      await refusedAlike(`xcf-none-${type}`, open(`xcf-none-${type}`, 'lot_size', '14', '15'), /no IPO with slug/);
    });

    it('refuses a value the database cannot store', async () => {
      const slug = `xcf-db-${type}`;
      await seedOpen(slug, null, null, 150);
      await refusedAlike(slug, ask(slug, 'face_value', 'blank', '3000000000'), /database refused the value \(22/);
    });

    it('refuses a timetable date the new-field check rejects', async () => {
      const slug = `xcf-gate-${type}`;
      await seedOpen(slug, 90, 100, 150);
      process.env.WRITE_GATE_ENFORCE_NEW_FIELDS = 'enforce';
      try {
        // After the close date but before the allotment date, so only the write's own check can refuse it.
        await refusedAlike(slug, open(slug, 'refund_date', 'blank', addDay(istDayIso(), 3)), /fails its check/);
      } finally {
        delete process.env.WRITE_GATE_ENFORCE_NEW_FIELDS;
      }
    });

    it('refuses a lone band floor typed in the wrong unit', async () => {
      const slug = `xcf-floor-${type}`;
      await seedOpen(slug, 40, null, 1200);
      await refusedAlike(slug, open(slug, 'price_min', '40', '4000'), /unit/);
    });

    it('plans without writing, then writes, then does both again on the held field', async () => {
      const slug = `xcf-ok-${type}`;
      await seedOpen(slug, 90, 100, 150);
      for (const [expected, value] of [['150', '152'], ['152', '154']]) {
        const c = open(slug, 'lot_size', expected, value);
        const before = await rowState(slug);
        const dry = await runCorrection(db as never, c, false);
        expect(dry).toMatchObject({ kind: 'PLANNED' });
        expect(await rowState(slug)).toEqual(before);
        expect(await runCorrection(db as never, c, true)).toEqual({ ...dry, kind: 'WRITTEN' });
      }
    });
  });

  it('refuses a listed IPO without the written exception and writes nothing', async () => {
    await seed('xcf-listed');
    await q(sql`UPDATE ipos SET open_date = '2022-02-03', close_date = '2022-02-08', listing_date = '2022-02-16' WHERE slug = 'xcf-listed'`);
    expect(await runCorrection(db as never, ask('xcf-listed', 'lot_size', '1000', '2000', { exception: undefined }), true))
      .toMatchObject({ kind: 'REFUSED', reason: expect.stringMatching(/not open/) });
    expect(await trail('xcf-listed')).toEqual([]);
  });

  // The VPS databases carry a hand-made check from before the migrations; a freshly migrated database does not.
  it('lets a database with the old status check store every terminal status', async () => {
    const dir = resolve(__dirname, '../../../web/drizzle/migrations');
    const file = readdirSync(dir).find((f) => f.endsWith('_ipo_status_check_terminal_states.sql'));
    const migration = file ? readFileSync(resolve(dir, file), 'utf8') : 'SELECT 1';
    await seed('xcf-check');
    const stored: string[] = [];
    await expect(db.transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE ipos ADD CONSTRAINT ipos_status_check CHECK ((status)::text = ANY ((ARRAY['UPCOMING'::character varying, 'OPEN'::character varying, 'LIVE'::character varying, 'CLOSED'::character varying, 'LISTED'::character varying])::text[])) NOT VALID`);
      for (const statement of migration.split('--> statement-breakpoint')) await tx.execute(sql.raw(statement));
      for (const status of ['WITHDRAWN', 'POSTPONED', 'DELISTED', 'LISTED']) {
        await tx.execute(sql`UPDATE ipos SET status = ${status} WHERE slug = 'xcf-check'`);
        stored.push(status);
      }
      tx.rollback();
    })).rejects.toThrow(/rollback/i);
    expect(stored).toEqual(['WITHDRAWN', 'POSTPONED', 'DELISTED', 'LISTED']);
  });
});
