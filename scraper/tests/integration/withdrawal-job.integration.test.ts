import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runWithdrawalJob, type WithdrawalJobDeps } from '../../src/scheduler/jobs/withdrawal-job';

/**
 * OD-388 on real Postgres: the candidate query and the status write. Run:
 * DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/withdrawal-job.integration.test.ts
 */
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (t: ReturnType<typeof sql>) => ((await db.execute(t)) as { rows: any[] }).rows;
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'xwd-%'`);
const filler = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
const nse = (extra: string[] = []) => [
  ...filler(60, (i) => ({ symbol: `M${i}`, name: `Main ${i} Ltd`, board: 'MAIN', isin: '', listingIso: '' })),
  ...filler(60, (i) => ({ symbol: `S${i}`, name: `Sme ${i} Ltd`, board: 'SME', isin: '', listingIso: '' })),
  ...extra.map((name) => ({ symbol: 'XWDT', name, board: 'SME', isin: '', listingIso: '' })),
] as never;
const deps = (extra: string[] = []): WithdrawalJobDeps => ({
  fetchNse: async () => nse(extra),
  fetchBse: async () => filler(1200, (i) => ({ scripCode: String(500000 + i), isin: '', name: `Bse ${i} Ltd` })) as never,
  fetchHtml: async () => '"issue_withdraw":1 "flags":{"withdrawn":true',
  pageIsOwn: async () => true,
  pageUrlByName: async () => null,
});
const status = (slug: string) => q(sql`SELECT status::text AS status FROM ipos WHERE slug = ${slug}`);

describe.skipIf(!process.env.DATABASE_URL)('automatic withdrawal on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    await q(sql`INSERT INTO ipos (company_name, slug, symbol, status, offering_type, segment, open_date, close_date, listing_date, verifier_url)
      VALUES ('Xwd Papers', 'xwd-papers', 'XWDT', 'LISTED', 'IPO', 'SME', '2026-06-26', '2026-07-03', '2026-07-06', 'https://www.chittorgarh.com/ipo/xwd-papers-ipo/1/')`);
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('withdraws with provenance, then lifts it when an exchange list holds the issue', async () => {
    expect((await runWithdrawalJob(deps())).withdrawn).toContain('xwd-papers');
    expect(await status('xwd-papers')).toEqual([{ status: 'WITHDRAWN' }]);
    expect(await q(sql`SELECT f.source::text AS source, f.data_lineage->>'method' AS method FROM field_sources f JOIN ipos i ON i.id = f.ipo_id
      WHERE i.slug = 'xwd-papers' AND f.field_name = 'status'`)).toEqual([{ source: 'CHITTORGARH', method: 'cg-auto-withdrawal' }]);
    expect((await runWithdrawalJob(deps(['Xwd Papers Ltd']))).lifted).toContain('xwd-papers');
    expect(await status('xwd-papers')).toEqual([{ status: 'CLOSED' }]);
  });
});
