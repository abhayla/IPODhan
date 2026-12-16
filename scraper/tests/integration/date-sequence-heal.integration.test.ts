import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runDateSequenceHeal } from '../../src/services/date-sequence-heal';

/**
 * A12 / OD-238 on real Postgres (ipodhan_test): the stored-row date-sequence heal.
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/date-sequence-heal.integration.test.ts
 */
// slug -> [status, open, close, allotment, listing, allotment writer]
type Fx = [string, string | null, string | null, string | null, string | null, string | null];
const FIXTURES: Record<string, Fx> = {
  'a12-allot-eq-close': ['LISTED', '2026-10-12', '2026-10-16', '2026-10-16', '2026-10-21', 'MONEYCONTROL'],
  'a12-allot-before-close': ['LISTED', '2026-09-25', '2026-10-01', '2026-09-29', '2026-10-07', 'MONEYCONTROL'],
  'a12-untracked': ['LISTED', '2026-10-01', '2026-10-06', '2026-10-06', '2026-10-09', null],
  'a12-coherent': ['LISTED', '2026-10-01', '2026-10-06', '2026-10-09', '2026-10-13', 'CHITTORGARH'],
  'a12-exchange-owned': ['LISTED', '2026-10-01', '2026-10-06', '2026-10-06', '2026-10-09', 'NSE'],
  'a12-admin': ['LISTED', '2026-10-01', '2026-10-06', '2026-10-06', '2026-10-09', 'ADMIN'],
  'a12-open-after-close': ['LISTED', '2026-10-20', '2026-10-06', '2026-10-09', '2026-10-13', 'MONEYCONTROL'],
  'a12-upcoming': ['UPCOMING', '2026-10-01', '2026-10-06', '2026-10-06', null, 'MONEYCONTROL'],
};
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const allotments = async () => Object.fromEntries((await q(sql`SELECT slug, allotment_date::text AS a FROM ipos WHERE slug LIKE 'a12-%'`)).map((r) => [r.slug, r.a]));
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'a12-%'`);
const run = (over = {}) => runDateSequenceHeal({ db: db as never, redis: null, apply: true, caller: 'test', ...over });

describe.skipIf(!process.env.DATABASE_URL)('stored-row date-sequence heal (A12) on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, [status, open, close, allot, listing, src]] of Object.entries(FIXTURES)) {
      await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, open_date, close_date, allotment_date, listing_date)
        VALUES (${slug}, ${slug}, ${status}::ipo_status, 'IPO', ${open}, ${close}, ${allot}, ${listing})`);
      if (src) await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) SELECT id, 'ipos', 'allotmentDate', ${src}::scraper_source, 60 FROM ipos WHERE slug = ${slug}`);
    }
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('dry run names the offenders and writes nothing', async () => {
    const r = await run({ apply: false });
    expect(r.written).toBe(0);
    expect((await allotments())['a12-allot-eq-close']).toBe('2026-10-16');
  });

  it('blanks only the broken allotment dates of retired or untracked writers, once', async () => {
    const reviewed: string[] = [];
    const r = await run({ onDecision: (row: { slug: string }, d: { verdict: string }) => reviewed.push(`${row.slug}:${d.verdict}`) });
    const now = await allotments();
    expect(now['a12-allot-eq-close']).toBeNull();
    expect(now['a12-allot-before-close']).toBeNull();
    expect(now['a12-untracked']).toBeNull();
    expect(now['a12-coherent']).toBe('2026-10-09');
    expect(now['a12-exchange-owned']).toBe('2026-10-06');
    expect(now['a12-admin']).toBe('2026-10-06');
    expect(now['a12-open-after-close']).toBe('2026-10-09');
    expect(now['a12-upcoming']).toBe('2026-10-06');
    expect(r.writtenSlugs.sort()).toEqual(['a12-allot-before-close', 'a12-allot-eq-close', 'a12-untracked']);
    expect(reviewed).toEqual(expect.arrayContaining(['a12-exchange-owned:REVIEW_ALLOTMENT_SOURCE', 'a12-admin:KEEP_ADMIN', 'a12-open-after-close:REVIEW_OTHER_FIELD']));
    // a second run changes nothing: the blank is not a violation
    const again = await run();
    expect(again.written).toBe(0);
  });

  it('keeps a value held by a scraper lock or admin protection', async () => {
    await q(sql`UPDATE ipos SET allotment_date = '2026-10-06', scraper_locked = true WHERE slug = 'a12-untracked'`);
    expect((await run()).written).toBe(0);
    expect((await allotments())['a12-untracked']).toBe('2026-10-06');
  });
});
