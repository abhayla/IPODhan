import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runLeadManagerFillPass } from '../../src/services/lead-manager-report82-fill';

/**
 * Blank SME lead manager fill from report 82, on real Postgres (ipodhan_test).
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/lead-manager-report82-fill.integration.test.ts
 */
const TODAY = '2026-12-22';
// slug -> [page id, segment, status, close date, stored lead managers]
type Fx = [string, string, string, string, string[] | null];
const FIXTURES: Record<string, Fx> = {
  'lmf-blank': ['959501', 'SME', 'CLOSED', '2026-12-11', null],
  'lmf-empty': ['959502', 'SME', 'LISTED', '2026-12-01', []],
  'lmf-named': ['959503', 'SME', 'CLOSED', '2026-12-11', ['Stored Capital Advisors Ltd.']],
  'lmf-old': ['959504', 'SME', 'LISTED', '2026-11-01', null],
  'lmf-mainboard': ['959505', 'MAINBOARD', 'CLOSED', '2026-12-11', null],
  'lmf-unsafe': ['959506', 'SME', 'CLOSED', '2026-12-11', null],
  'lmf-open': ['959507', 'SME', 'OPEN', '2026-12-24', null],
};
const REPORT = Object.values(FIXTURES).map(([id]) => ({
  Company: `<a href="https://www.chittorgarh.com/ipo/x-ipo/${id}/">X IPO</a>`,
  'Left Lead Manager': `<a href="https://www.chittorgarh.com/report/x/" title="Comfort Securities Ltd. Lead Manager Review">Comfort Securities</a>`,
}));
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const stored = async () => Object.fromEntries((await q(sql`SELECT slug, lead_managers AS lm FROM ipos WHERE slug LIKE 'lmf-%'`)).map((r) => [r.slug, r.lm]));
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'lmf-%'`);
const run = (over = {}) => runLeadManagerFillPass({
  db: db as never, redis: null, records: REPORT, apply: true, today: TODAY, windowDays: 30, caller: 'test', skipSlugs: new Set(['lmf-unsafe']), ...over,
});

describe.skipIf(!process.env.DATABASE_URL)('blank lead manager fill on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, [pageId, segment, status, close, lm]] of Object.entries(FIXTURES)) {
      await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, segment, close_date, lead_managers, verifier_url)
        VALUES (${slug}, ${slug}, ${status}::ipo_status, 'IPO', ${segment}, ${close}::date, ${lm === null ? null : JSON.stringify(lm)}::jsonb, ${`https://www.chittorgarh.com/ipo/x-ipo/${pageId}/`})`);
    }
  });
  afterAll(async () => { await cleanup(); });

  it('refuses to run without a window', async () => {
    await expect(run({ windowDays: undefined })).rejects.toThrow(/windowDays is required/);
  });

  it('dry run counts blanks and fillable rows and writes nothing', async () => {
    expect(await run({ apply: false })).toMatchObject({ blank: 3, fillable: 2, written: 0 });
    expect((await stored())['lmf-blank']).toBeNull();
  });

  it('fills only blank SME rows closed inside the window, with source and child row; never an older or a named one', async () => {
    const r = await run();
    expect(r.writtenSlugs).toEqual(['lmf-blank', 'lmf-empty']);
    const after = await stored();
    expect(after['lmf-blank']).toEqual(['Comfort Securities Ltd.']);
    expect(after['lmf-empty']).toEqual(['Comfort Securities Ltd.']);
    expect(after['lmf-named']).toEqual(['Stored Capital Advisors Ltd.']);
    for (const slug of ['lmf-old', 'lmf-mainboard', 'lmf-unsafe', 'lmf-open']) expect(after[slug]).toBeNull();
    const prov = await q(sql`SELECT fs.source::text AS source, fs.data_lineage->>'url' AS url FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id WHERE i.slug = 'lmf-blank' AND fs.field_name = 'leadManagers'`);
    expect(prov).toEqual([{ source: 'CHITTORGARH', url: 'https://webnodejs.chittorgarh.com/cloud/report/data-read/82/' }]);
    const brlm = await q(sql`SELECT m.name FROM ipo_intermediaries m JOIN ipos i ON i.id = m.ipo_id WHERE i.slug = 'lmf-blank' AND m.role = 'BRLM'`);
    expect(brlm).toEqual([{ name: 'Comfort Securities Ltd.' }]);
    expect((await run()).written).toBe(0);
  });
});

// The real report 82 rows (captured 2026-12-22) against the real production shapes of those IPOs that day: each listed
// no lead manager while the report named one. Only Sobo Films had closed inside the 30 days.
const real = JSON.parse(readFileSync(fileURLToPath(new URL('../fixtures/chittorgarh/report82-sme-lead-manager-2026.json', import.meta.url)), 'utf8')).reportTableData as Array<Record<string, unknown>>;
const PROD = [
  ['lmf-real-sobo-films', '2717', 'CLOSED', '2026-12-11'],
  ['lmf-real-sham-foam', '2869', 'LISTED', '2026-08-13'],
  ['lmf-real-ajwa-projects', '2761', 'LISTED', '2026-10-30'],
] as const;

describe.skipIf(!process.env.DATABASE_URL)('blank lead manager fill on real report 82 rows', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, pageId, status, close] of PROD) {
      await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, segment, close_date, verifier_url)
        VALUES (${slug}, ${slug}, ${status}::ipo_status, 'IPO', 'SME', ${close}::date, ${`https://www.chittorgarh.com/ipo/x-ipo/${pageId}/`})`);
    }
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('gives Sobo Films its stated lead manager and leaves the older closes blank', async () => {
    const r = await run({ records: real, skipSlugs: new Set<string>() });
    expect(r.writtenSlugs).toEqual(['lmf-real-sobo-films']);
    const after = await stored();
    expect(after['lmf-real-sobo-films']).toEqual(['Comfort Securities Ltd.']);
    expect(after['lmf-real-sham-foam']).toBeNull();
    expect(after['lmf-real-ajwa-projects']).toBeNull();
  });
});
