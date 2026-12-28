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

/** IST calendar day `n` days back. */
const ago = (n: number) => sql.raw(`((now() AT TIME ZONE 'Asia/Kolkata')::date - ${n})`);
const seed = (slug: string, status: string, segment: string, exchange: string, closedDaysAgo: number) =>
  q(sql`INSERT INTO ipos (company_name, slug, symbol, status, offering_type, segment, listing_exchanges, open_date, close_date, listing_date, verifier_url)
    VALUES (${slug}, ${slug}, 'XWDT', ${status}, 'IPO', ${segment}, ${exchange}::jsonb, ${ago(closedDaysAgo + 2)}, ${ago(closedDaysAgo)}, ${ago(1)},
      'https://www.chittorgarh.com/ipo/xwd-papers-ipo/1/')`);

describe.skipIf(!process.env.DATABASE_URL)('automatic withdrawal on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    await seed('xwd-mainboard', 'CLOSED', 'MAINBOARD', '["NSE","BSE"]', 3);
    await seed('xwd-nse-sme', 'CLOSED', 'SME', '["NSE"]', 4);
    await seed('xwd-bse-sme', 'CLOSED', 'SME', '["BSE"]', 7);
    await seed('xwd-old', 'CLOSED', 'SME', '["NSE"]', 8);
    await seed('xwd-listed', 'LISTED', 'SME', '["NSE"]', 3);
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('withdraws only rows closed within 7 days, never a LISTED row, then lifts on an exchange record', async () => {
    const scoped = ['xwd-bse-sme', 'xwd-mainboard', 'xwd-nse-sme'];
    const first = await runWithdrawalJob(deps());
    expect(first.withdrawn.filter((s) => s.startsWith('xwd-')).sort()).toEqual(scoped);
    expect(await status('xwd-old')).toEqual([{ status: 'CLOSED' }]);
    expect(await status('xwd-listed')).toEqual([{ status: 'LISTED' }]);
    for (const slug of scoped) expect(await status(slug)).toEqual([{ status: 'WITHDRAWN' }]);
    expect(await q(sql`SELECT f.source::text AS source, f.data_lineage->>'method' AS method FROM field_sources f JOIN ipos i ON i.id = f.ipo_id
      WHERE i.slug = 'xwd-mainboard' AND f.field_name = 'status'`)).toEqual([{ source: 'CHITTORGARH', method: 'cg-auto-withdrawal' }]);

    const lifted = await runWithdrawalJob(deps(scoped.map((s) => s)));
    expect(lifted.lifted.sort()).toEqual(scoped);
    expect(await status('xwd-mainboard')).toEqual([{ status: 'CLOSED' }]);
  });

  it('leaves a row whose status changed while its page was being read', async () => {
    await seed('xwd-race', 'CLOSED', 'SME', '["NSE"]', 2);
    const result = await runWithdrawalJob({
      ...deps(),
      fetchHtml: async () => {
        await q(sql`UPDATE ipos SET status = 'LISTED' WHERE slug = 'xwd-race'`);
        return '"issue_withdraw":1 "flags":{"withdrawn":true';
      },
    });
    expect(result.withdrawn).not.toContain('xwd-race');
    expect(await status('xwd-race')).toEqual([{ status: 'LISTED' }]);
  });
});
