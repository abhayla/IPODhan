/**
 * OD-221 + OD-224 (E1687 re-land guard) on the real database (ipodhan_test only), through the real
 * processPendingFilings with the real persister deps: an OCR price band advertisement that prints a
 * different open and close date must NOT replace the stored dates of a LISTED IPO, whether the stored
 * date is owned by a website (field_sources CHITTORGARH, OD-221) or has no recorded writer (OD-224).
 * Same shape as the 15 Dec staging misreads (KSH close 2025-12-18 -> 12-19, Behari Lal 08-14 -> 08-17).
 * The dates are NOT stripped from the envelope here, unlike ocr-loses-disagreement.integration.test.ts.
 * Scope: the persister's fallback door, where E-1 dates are refused without a claim (OD-66, #862). The claimed (field
 * plan walk) route is guarded by ocrValueKeepsWebsiteOwner and proved by the KSH unit cases in
 * tests/unit/services/ocr-keeps-website-owner.test.ts; this file keeps the end-to-end outcome (stored dates unchanged)
 * from regressing whichever door a future change opens.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ipodhan_test \
 *     npx vitest run -c vitest.integration.config.ts tests/integration/ocr-keeps-confirmed-dates.integration.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import * as schema from '../../../packages/shared/src/db/schema';

const DATABASE_URL = process.env.DATABASE_URL;
const OWNED = '00000000-0000-4000-8000-0000000d6221';
const UNOWNED = '00000000-0000-4000-8000-0000000d6224';
const SHA = '9dcfc5f07f89563839092e55b0c327396266ae752db5a564844e2071a7a9f8ef';
const FIXTURE = resolve(__dirname, '../fixtures/ocr/steamhouse-price-band-ad.envelope.json');
let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let storeDir: string;
const rows = (r: any) => (r.rows ?? r) as any[];

describe.skipIf(!DATABASE_URL)('OCR dates never replace a stored confirmed or unowned date (ipodhan_test)', () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 2, options: '-c timezone=UTC' });
    db = drizzle(pool, { schema });
    const name = rows(await db.execute(sql`SELECT current_database() AS d`))[0].d;
    if (name !== 'ipodhan_test') throw new Error(`refusing to run against ${name}`);
    storeDir = mkdtempSync(join(tmpdir(), 'od221-store-'));
    for (const [id, slug] of [[OWNED, 'od-221-owned-dates-ltd'], [UNOWNED, 'od-224-unowned-dates-ltd']] as const) {
      await db.execute(sql`DELETE FROM ipos WHERE id = ${id}::uuid`);
      // A LISTED IPO well past the live window; stored open 09-10 and close 09-12, the advert prints 09-09 and 09-11.
      await db.execute(sql`
        INSERT INTO ipos (id, company_name, slug, status, segment, open_date, close_date, listing_date, price_range_min, price_range_max, lot_size)
        VALUES (${id}::uuid, ${slug}, ${slug}, 'LISTED', 'MAINBOARD', '2026-09-10', '2026-09-12', '2026-09-18', 77, 80, 185)`);
      await db.execute(sql`
        INSERT INTO documents (ipo_id, type, title, url, extraction_status, sequence_number, sha256, filing_date)
        VALUES (${id}::uuid, 'PRICE_BAND_AD', 'od221 ocr ad', ${'https://example.test/od221-ad-' + id + '-' + Date.now() + '.pdf'}, 'PENDING', 2, ${SHA}, '2026-09-05')`);
      mkdirSync(join(storeDir, id), { recursive: true });
    }
    // Only the first IPO's dates have a recorded writer: Chittorgarh (a website owner, OD-221).
    await db.execute(sql`
      INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence)
      VALUES (${OWNED}::uuid, 'ipos', '', 'openDate', 'CHITTORGARH', 70), (${OWNED}::uuid, 'ipos', '', 'closeDate', 'CHITTORGARH', 70)`);
  });

  afterAll(async () => {
    if (!pool) return;
    await db.execute(sql`DELETE FROM ipos WHERE id IN (${OWNED}::uuid, ${UNOWNED}::uuid)`);
    await pool.end();
    if (storeDir) rmSync(storeDir, { recursive: true, force: true });
  });

  it.each([
    ['website-owned (OD-221)', OWNED, 'od-221-owned-dates-ltd'],
    ['unowned (OD-224)', UNOWNED, 'od-224-unowned-dates-ltd'],
  ])('keeps the stored open and close date: %s', async (_label, id, slug) => {
    const { processPendingFilings, buildAutoPersistDeps, defaultExtractorRunner } = await import(
      '../../src/services/filing-auto-persist'
    );
    const { documentPath } = await import('../../src/services/document-store');
    writeFileSync(documentPath(id, 'PRICE_BAND_AD', SHA, storeDir), '%PDF-1.4 placeholder: extractor replaced by the captured envelope\n');
    const deps = buildAutoPersistDeps();
    deps.storeDir = storeDir;
    deps.runExtractor = (() => ({ ok: true, extraction: JSON.parse(readFileSync(FIXTURE, 'utf-8')) })) as unknown as typeof defaultExtractorRunner;
    const res = await processPendingFilings({ id, companyName: slug, slug, segment: "MAINBOARD" }, deps); console.log("RES", JSON.stringify(res));

    const ipo = rows(await db.execute(sql`
      SELECT open_date::text AS open, close_date::text AS close FROM ipos WHERE id = ${id}::uuid`))[0];
    expect(ipo.open).toBe('2026-09-10');
    expect(ipo.close).toBe('2026-09-12');
  }, 900_000);
});
