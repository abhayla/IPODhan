import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql, inArray } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository, resolveIpoRow, IdentityHeldForReviewError } from '@ipodhan/shared';
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import { generateIPOSlug } from '@ipodhan/shared/utils/slug';
import { DEFAULT_IDENTITY_RULES } from '@ipodhan/shared/write-path';
import { syncHolds } from '../../src/services/identity-holds-job.js';
import { upsertIPO } from '../../src/services/data-persister.js';
import { DataConsolidationOrchestrator } from '../../src/services/data-consolidation-orchestrator.js';
import { FEATURE_FLAGS } from '../../src/config/feature-flags.js';
import { DataConflictsRepository, FieldSourcesRepository } from '@ipodhan/shared/repositories';
import { normalizeIdentityCompanyName } from '../../../packages/shared/src/utils/identity-decoration';

/**
 * OD-68 / OD-69 (docs/design/data-sourcing-pull-model.md §2.3.3.2, scenarios S1, S2, S6, S7),
 * proven on the REAL `resolveIpoRow` + `IPORepository.create` against Postgres (ipodhan_test).
 *
 * Each case seeds the row that already existed (copied from ipodhan_staging on 2026-09-23:
 * name, segment, open date, price band, symbol, CIN), feeds the incoming record in the shape the
 * source really sent it, and runs exactly what `upsertIPO` does — resolve, and create only when
 * nothing bound — then COUNTS the rows that fold to that company.
 *
 * To run (from scraper/):
 *   DATABASE_URL=postgresql://ipodhan_app:<pw>@localhost:15432/ipodhan_test \
 *     npx vitest run -c vitest.integration.config.ts tests/integration/identity-matching-od68.integration.test.ts
 */

const DATABASE_URL = process.env.DATABASE_URL;
const SKIP_REASON = 'identity-matching-od68: DATABASE_URL not set (see file header)';

const ID = {
  rays: '00000000-0000-4000-9068-000000000001',
  himalayanSolar: '00000000-0000-4000-9068-000000000002',
  technocraft: '00000000-0000-4000-9068-000000000003',
  gv: '00000000-0000-4000-9068-000000000004',
  mergeA: '00000000-0000-4000-9068-000000000005',
  mergeB: '00000000-0000-4000-9068-000000000006',
  postpone: '00000000-0000-4000-9068-000000000007',
  laxmiIndia: '00000000-0000-4000-9068-000000000008',
  sunriseSme: '00000000-0000-4000-9068-000000000009',
  withdrawn: '00000000-0000-4000-9068-000000000010',
};
const SEEDED = Object.values(ID);
const FOLDS = ['rays of belief', 'himalayan solar', 'himalaya nutravedics', 'technocraft ventures', 'technocrats plasma systems', 'g v electricals', 'od68 merge probe', 'od68 postpone probe', 'laxmi finance', 'sunrise agro', 'od71 withdrawn refile'];

let pool: Pool | null = null;
let db: ReturnType<typeof drizzle> | null = null;
let repo: IPORepository | null = null;

const noRedis = {
  get: async () => null,
  set: async () => 'OK',
  setex: async () => 'OK',
  del: async () => 0,
  keys: async () => [],
  scan: async () => ['0', []],
} as never;

async function rowsFolding(fold: string): Promise<{ id: string; slug: string; companyName: string }[]> {
  const all = await db!.select({ id: schema.ipos.id, slug: schema.ipos.slug, companyName: schema.ipos.companyName }).from(schema.ipos);
  return all.filter((r) => normalizeIdentityCompanyName(r.companyName) === fold);
}

async function cleanup() {
  const all = await db!.select({ id: schema.ipos.id, companyName: schema.ipos.companyName }).from(schema.ipos);
  const ids = all.filter((r) => SEEDED.includes(r.id) || FOLDS.includes(normalizeIdentityCompanyName(r.companyName))).map((r) => r.id);
  await db!.execute(sql`DELETE FROM audit_logs WHERE action_type IN ('IDENTITY_HELD_FOR_REVIEW', 'IDENTITY_HOLD_OVERRIDDEN')`);
  if (ids.length === 0) return;
  await db!.delete(schema.fieldSources).where(inArray(schema.fieldSources.ipoId, ids));
  await db!.delete(schema.ipoSlugRedirects).where(inArray(schema.ipoSlugRedirects.ipoId, ids));
  await db!.delete(schema.ipos).where(inArray(schema.ipos.id, ids));
}

/** What upsertIPO does with an incoming record: resolve once; create only when nothing bound. */
async function ingest(rec: {
  companyName: string;
  openDate: string | null;
  priceRangeMin: number | null;
  segment: 'MAINBOARD' | 'SME';
  symbol?: string | null;
  isin?: string | null;
}, override?: { by: string; reason: string }): Promise<'bound' | 'created' | 'held'> {
  // With the join switch on the resolver itself may hold (requirement 1.18), also on a price band alone beside a
  // listed page (S2: held, as with the switch off); a human override then creates.
  try {
    const bound = await resolveIpoRow(repo!, {
      companyName: rec.companyName,
      normalizedName: normalizeCompanyNameForMatching(rec.companyName),
      slug: generateIPOSlug(rec.companyName),
      symbol: rec.symbol ?? null,
      isin: rec.isin ?? null,
      openDate: rec.openDate,
      priceRangeMin: rec.priceRangeMin,
      segment: rec.segment,
    });
    if (bound) return 'bound';
  } catch (e) {
    if (!(e instanceof IdentityHeldForReviewError)) throw e;
    if (!override) return 'held';
  }
  try {
    await repo!.create({
      companyName: rec.companyName,
      slug: generateIPOSlug(rec.companyName),
      offeringType: 'IPO',
      segment: rec.segment,
      status: 'UPCOMING',
      openDate: rec.openDate,
      priceRangeMin: rec.priceRangeMin,
      symbol: rec.symbol ?? null,
      isin: rec.isin ?? null,
    } as never, override ? { identityHoldOverride: override } : undefined);
    return 'created';
  } catch (e) {
    if (e instanceof IdentityHeldForReviewError) return 'held';
    throw e;
  }
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  pool = new Pool({ connectionString: DATABASE_URL, max: 4, options: '-c timezone=UTC' });
  db = drizzle(pool, { schema });
  repo = new IPORepository(db as never, noRedis);
});

beforeEach(async () => {
  if (!db) return;
  await cleanup();
  await db.execute(sql`
    INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, price_range_min, price_range_max, symbol, cin)
    VALUES
      (${ID.rays}::uuid, 'Rays of Belief Limited- For Profit Social Enterprise', 'rays-of-belief-ltd', 'IPO', 'MAINBOARD', 'LISTED', '2026-09-01', 227, 239, 'MOMSBELIEF', 'U85110DL2017PLC322623'),
      (${ID.himalayanSolar}::uuid, 'Himalayan Solar Ltd.', 'himalayan-solar-ltd', 'IPO', 'SME', 'UPCOMING', '2026-09-25', 98, 103, 'HIMALAYAN', 'U40100HR2015PLC056609'),
      (${ID.technocraft}::uuid, 'Technocraft Ventures Ltd.', 'technocraft-ventures-ltd', 'IPO', 'MAINBOARD', 'LISTED', '2026-08-07', 212, 212, 'TECHNOCRAF', NULL),
      (${ID.gv}::uuid, 'G.V.Electricals Ltd.', 'g-v-electricals-ltd', 'IPO', 'SME', 'LISTED', '2026-07-31', 130, 130, 'GVELECTRIC', NULL),
      (${ID.postpone}::uuid, 'OD68 Postpone Probe Ltd.', 'od68-postpone-probe-ltd', 'IPO', 'SME', 'UPCOMING', '2026-10-05', 100, 105, NULL, NULL),
      (${ID.laxmiIndia}::uuid, 'Laxmi India Finance Ltd', 'laxmi-india-finance-ltd', 'IPO', 'MAINBOARD', 'UPCOMING', '2026-10-01', 150, 158, NULL, NULL),
      (${ID.sunriseSme}::uuid, 'Sunrise Agro Ltd', 'sunrise-agro-sme-ltd', 'IPO', 'SME', 'UPCOMING', '2026-10-01', 50, 52, NULL, NULL),
      (${ID.withdrawn}::uuid, 'OD71 Withdrawn Refile Ltd', 'od71-withdrawn-refile-ltd-draft1', 'IPO', 'MAINBOARD', 'WITHDRAWN', NULL, NULL, NULL, NULL, NULL)
  `);
});

afterAll(async () => {
  if (db) await cleanup();
  await pool?.end();
});

describe.skipIf(!DATABASE_URL).each(['false', 'true'])('OD-68 matching on the real resolver + create path (ipodhan_test), join switch %s', (join) => {
  let before: string | undefined;
  beforeAll(() => { before = process.env.ENABLE_EARLY_PAGE_JOIN; process.env.ENABLE_EARLY_PAGE_JOIN = join; });
  afterAll(() => { if (before === undefined) delete process.env.ENABLE_EARLY_PAGE_JOIN; else process.env.ENABLE_EARLY_PAGE_JOIN = before; });

  it('S1/S7 Rays of Belief: the aggregator shape "Rays of Belief Ltd. O" (price 0, no symbol) lands in the ONE existing row', async () => {
    const outcome = await ingest({ companyName: 'Rays of Belief Ltd. O', openDate: '2026-09-01', priceRangeMin: null, segment: 'MAINBOARD' });
    const rows = await rowsFolding('rays of belief');
    expect({ outcome, rows: rows.map((r) => r.slug) }).toEqual({ outcome: 'bound', rows: ['rays-of-belief-ltd'] });
  });

  it('S1 as it happened on 2026-09-01: the row had no open date or band yet, and "Rays of Belief Ltd. O" arrived — no second row', async () => {
    await db!.execute(sql`UPDATE ipos SET open_date = NULL, price_range_min = NULL, price_range_max = NULL, symbol = NULL, cin = NULL WHERE id = ${ID.rays}::uuid`);
    const outcome = await ingest({ companyName: 'Rays of Belief Ltd. O', openDate: '2026-09-01', priceRangeMin: null, segment: 'MAINBOARD' });
    const rows = await rowsFolding('rays of belief');
    expect(['bound', 'held']).toContain(outcome);
    expect(rows.map((r) => r.slug)).toEqual(['rays-of-belief-ltd']);
  });

  it('S3 title text: "Rays of Belief Limited" with a different band but the same open date binds by the identity fold, never a new row', async () => {
    await db!.execute(sql`UPDATE ipos SET symbol = NULL, price_range_min = NULL WHERE id = ${ID.rays}::uuid`);
    const outcome = await ingest({ companyName: 'Rays of Belief Limited', openDate: '2026-09-01', priceRangeMin: 227, segment: 'MAINBOARD' });
    expect(outcome).toBe('bound');
    expect((await rowsFolding('rays of belief')).map((r) => r.slug)).toEqual(['rays-of-belief-ltd']);
  });

  it('S7 Rays of Belief: the BSE shape "Rays of Belief Limited" (same open date + band) lands in the ONE existing row', async () => {
    const outcome = await ingest({ companyName: 'Rays of Belief Limited', openDate: '2026-09-01', priceRangeMin: 227, segment: 'MAINBOARD' });
    expect(outcome).toBe('bound');
    expect((await rowsFolding('rays of belief')).map((r) => r.slug)).toEqual(['rays-of-belief-ltd']);
  });

  it('MAJOR-1 postponement: a keyless UPCOMING row whose open date moves 7 days binds the SAME row (OD-35), never held', async () => {
    const outcome = await ingest({ companyName: 'OD68 Postpone Probe Ltd.', openDate: '2026-10-12', priceRangeMin: 100, segment: 'SME' });
    expect(outcome).toBe('bound');
    expect((await rowsFolding('od68 postpone probe')).map((r) => r.id)).toEqual([ID.postpone]);
  });

  it('S2 hold: a same-name record whose KNOWN price band contradicts the row is held - no second row, and the hold is RECORDED in audit_logs', async () => {
    const outcome = await ingest({ companyName: 'Rays of Belief Ltd.', openDate: '2026-09-01', priceRangeMin: 300, segment: 'MAINBOARD' });
    expect(outcome).toBe('held');
    expect((await rowsFolding('rays of belief')).map((r) => r.slug)).toEqual(['rays-of-belief-ltd']);
    const held = await db!.execute(sql`SELECT ipo_id::text AS ipo, new_value FROM audit_logs WHERE action_type = 'IDENTITY_HELD_FOR_REVIEW'`);
    expect(held.rows).toEqual([{ ipo: ID.rays, new_value: 'rays-of-belief-ltd' }]);
    // A re-scrape the same day does not add a second audit row.
    expect(await ingest({ companyName: 'Rays of Belief Ltd.', openDate: '2026-09-01', priceRangeMin: 300, segment: 'MAINBOARD' })).toBe('held');
    const again = await db!.execute(sql`SELECT count(*)::int AS n FROM audit_logs WHERE action_type = 'IDENTITY_HELD_FOR_REVIEW'`);
    expect(again.rows[0]).toEqual({ n: 1 });
  });

  it('the hold ends by itself once both ISINs are known and differ: the other company gets its own page', async () => {
    const other = { companyName: 'Rays of Belief (North) Ltd.', openDate: '2026-09-01', priceRangeMin: 300, segment: 'MAINBOARD' as const };
    await db!.execute(sql`UPDATE ipos SET isin = 'INE000A01011' WHERE id = ${ID.rays}::uuid`);
    expect(await ingest(other)).toBe('held');
    expect(await ingest({ ...other, isin: 'INE000B01019' })).toBe('created');
    expect(await ingest({ ...other, isin: 'INE000B01019' })).toBe('bound');
  });

  it('MAJOR-2 override: a human override creates the held record and records who and why', async () => {
    const outcome = await ingest(
      { companyName: 'Rays of Belief Ltd. O', openDate: '2026-09-01', priceRangeMin: 300, segment: 'MAINBOARD' },
      { by: 'admin@test', reason: 'confirmed a separate offering' }
    );
    expect(outcome).toBe('created');
    const o = await db!.execute(sql`SELECT admin_user, new_value FROM audit_logs WHERE action_type = 'IDENTITY_HOLD_OVERRIDDEN'`);
    expect(o.rows).toEqual([{ admin_user: 'admin@test', new_value: 'rays-of-belief-ltd-o' }]);
  });

  it('MAJOR-3: "Laxmi Finance Ltd" is NOT held against "Laxmi India Finance Ltd" (different companies) - created', async () => {
    const outcome = await ingest({ companyName: 'Laxmi Finance Ltd', openDate: '2026-10-08', priceRangeMin: 90, segment: 'MAINBOARD' });
    expect(outcome).toBe('created');
    expect((await rowsFolding('laxmi finance')).length).toBe(2);
  });

  it('MAJOR-3: an SME and a MAINBOARD issue with the same cleaned name are NOT held - created', async () => {
    const outcome = await ingest({ companyName: 'Sunrise Agro Limited', openDate: '2026-10-10', priceRangeMin: 300, segment: 'MAINBOARD' });
    expect(outcome).toBe('created');
    expect((await rowsFolding('sunrise agro')).length).toBe(2);
  });

  it('S1 suffix-only duplicate (G.V. Electricals shape): "G.V. Electricals Ltd. O" lands in the ONE existing row', async () => {
    const outcome = await ingest({ companyName: 'G.V. Electricals Ltd. O', openDate: '2026-07-31', priceRangeMin: 130, segment: 'SME' });
    expect(outcome).toBe('bound');
    expect((await rowsFolding('g v electricals')).map((r) => r.slug)).toEqual(['g-v-electricals-ltd']);
  });

  it('S6 look-alike: Himalaya Nutravedics India Limited is NOT Himalayan Solar Limited — two rows', async () => {
    const outcome = await ingest({ companyName: 'Himalaya Nutravedics India Limited', openDate: '2026-09-22', priceRangeMin: 100, segment: 'SME', symbol: 'HNIL' });
    expect(outcome).toBe('created');
    expect((await rowsFolding('himalayan solar')).length).toBe(1);
    expect((await rowsFolding('himalaya nutravedics')).length).toBe(1);
  });

  it('S6 look-alike: Technocrats Plasma Systems Ltd. is NOT Technocraft Ventures Ltd. — two rows', async () => {
    const outcome = await ingest({ companyName: 'Technocrats Plasma Systems Ltd.', openDate: '2026-08-14', priceRangeMin: 132, segment: 'SME', symbol: 'TECHNOCRAT' });
    expect(outcome).toBe('created');
    expect((await rowsFolding('technocraft ventures')).length).toBe(1);
    expect((await rowsFolding('technocrats plasma systems')).length).toBe(1);
  });

  it('OD-71: a WITHDRAWN row never binds a refiling by name - the refiled draft is a new offering, two rows', async () => {
    // The withdrawn seed row is given a distinct slug (od71-withdrawn-refile-ltd-draft1) so the
    // NAME-based tiers (findByNormalizedName / findBySlug) are the only path that could bind the
    // incoming record to it (no slug collision to mask the check). Before the fix,
    // findByNormalizedName returned the WITHDRAWN row and nameMatchContradiction let it bind.
    const outcome = await ingest({ companyName: 'OD71 Withdrawn Refile Ltd', openDate: null, priceRangeMin: null, segment: 'MAINBOARD' });
    expect(outcome).toBe('created');
    const rows = await rowsFolding('od71 withdrawn refile');
    expect(rows.length).toBe(2);
    // The withdrawn row itself is untouched (still WITHDRAWN, still its own slug).
    const withdrawn = await db!.execute(sql`SELECT status, slug FROM ipos WHERE id = ${ID.withdrawn}::uuid`);
    expect(withdrawn.rows).toEqual([{ status: 'WITHDRAWN', slug: 'od71-withdrawn-refile-ltd-draft1' }]);
  });
});

describe.skipIf(!DATABASE_URL)('OD-69 merge refusal on the real mergeDuplicateInto (ipodhan_test)', () => {
  async function seedPair(a: { cin: string | null; open: string }, b: { cin: string | null; open: string }) {
    await db!.execute(sql`
      INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, cin)
      VALUES
        (${ID.mergeA}::uuid, 'OD68 Merge Probe Ltd', 'od68-merge-probe-a', 'IPO', 'SME', 'UPCOMING', ${a.open}, ${a.cin}),
        (${ID.mergeB}::uuid, 'OD68 Merge Probe Limited', 'od68-merge-probe-b', 'IPO', 'SME', 'UPCOMING', ${b.open}, ${b.cin})
    `);
  }

  it('refuses a pair whose CIN differs, even with forceDifferentName', async () => {
    await seedPair({ cin: 'U11111DL2017PLC000001', open: '2026-10-01' }, { cin: 'U22222DL2017PLC000002', open: '2026-10-01' });
    await expect(repo!.mergeDuplicateInto(ID.mergeA, ID.mergeB, { apply: false, forceDifferentName: true })).rejects.toThrow(/cin disagrees/);
  });

  it('refuses a pair whose open date differs by even one day (Himalayan Solar / Himalaya Nutravedics were 3 apart)', async () => {
    await seedPair({ cin: null, open: '2026-10-01' }, { cin: null, open: '2026-10-02' });
    await expect(repo!.mergeDuplicateInto(ID.mergeA, ID.mergeB, { apply: false })).rejects.toThrow(/open date/i);
  });

  it('still plans a merge for one IPO stored twice (same open date, no disagreeing identifier)', async () => {
    await seedPair({ cin: null, open: '2026-10-01' }, { cin: 'U33333DL2017PLC000003', open: '2026-10-01' });
    const plan = await repo!.mergeDuplicateInto(ID.mergeA, ID.mergeB, { apply: false });
    expect(plan.applied).toBe(false);
  });
});

it.skipIf(!!DATABASE_URL)(SKIP_REASON, () => {});

/**
 * OD-255 / OD-256 (requirement 1.18): a later exchange record joins the early page made from the
 * Chittorgarh list, is held when unsure, and never makes a second page. Names are the real early
 * pages the recorder judged on production on 28 Dec 2026.
 */
describe.skipIf(!DATABASE_URL)('OD-255 early page join on the real resolver (ipodhan_test)', () => {
  const PREFIX = '00000000-0000-4000-9255-';
  const soon = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const moved = new Date(Date.now() + 11 * 86_400_000).toISOString().slice(0, 10);
  const closes = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  const seed = (n: number, name: string, segment: 'MAINBOARD' | 'SME', over: { symbol?: string; min?: number; max?: number; close?: string | null } = {}) =>
    db!.execute(sql`INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, close_date, price_range_min, price_range_max, symbol)
      VALUES (${PREFIX + String(n).padStart(12, '0')}::uuid, ${name}, ${'early-' + generateIPOSlug(name)}, 'IPO', ${segment}, 'UPCOMING', ${soon}, ${over.close === undefined ? closes : over.close}, ${over.min ?? 100}, ${over.max ?? 105}, ${over.symbol ?? null})`);

  const arrive = (companyName: string, over: { source?: 'NSE' | 'BSE'; segment?: 'MAINBOARD' | 'SME'; min?: number; max?: number | null; openDate?: string; closeDate?: string | null } = {}) =>
    resolveIpoRow(repo!, {
      companyName,
      normalizedName: normalizeCompanyNameForMatching(companyName),
      slug: generateIPOSlug(companyName),
      openDate: over.openDate ?? soon,
      closeDate: over.closeDate === undefined ? closes : over.closeDate,
      priceRangeMin: over.min ?? 100,
      priceRangeMax: over.max === undefined ? 105 : over.max,
      segment: over.segment ?? 'SME',
      sourceKeys: [{ source: over.source ?? 'NSE', keyType: (over.source ?? 'NSE') === 'NSE' ? 'NSE_ISSUE' : 'BSE_IPO_NO', keyValue: `T255${companyName.length}` }],
    });
  const outcome = async (p: Promise<unknown>) => {
    try {
      const row = (await p) as { companyName: string } | null;
      return row ? `joined ${row.companyName}` : 'not joined';
    } catch (e) {
      if (e instanceof IdentityHeldForReviewError) return 'held';
      throw e;
    }
  };
  const clear = async () => {
    await db!.execute(sql`DELETE FROM identity_holds WHERE claim_key LIKE '%t255%' OR reason LIKE '% may be the early page %'`);
    await db!.execute(sql`DELETE FROM audit_logs WHERE action_type = 'IDENTITY_HELD_FOR_REVIEW'`);
    await db!.execute(sql`DELETE FROM ipos WHERE id::text LIKE ${PREFIX + '%'}`);
  };
  let flag: string | undefined;
  beforeAll(() => { flag = process.env.ENABLE_EARLY_PAGE_JOIN; });
  beforeEach(async () => { await clear(); process.env.ENABLE_EARLY_PAGE_JOIN = 'true'; });
  afterAll(async () => {
    if (flag === undefined) delete process.env.ENABLE_EARLY_PAGE_JOIN; else process.env.ENABLE_EARLY_PAGE_JOIN = flag;
    if (db) await clear();
  });

  // Requirement 1.18 (D255). Same name joins although the date moved; one slip needs dates and band equal.
  const cases: Array<[string, 'MAINBOARD' | 'SME', string, string | undefined]> = [
    ['Shriram Food Industry', 'SME', 'Shriram Foods Industry Limited', moved],
    ['Transline Technologies', 'MAINBOARD', 'Transline Technology Limited', moved],
    ['Shriran Food Industry', 'SME', 'Shriram Food Industry Limited', undefined],
  ];
  it.each(cases)('joins %s when the %s record arrives as %s', async (page, segment, exchangeName, openDate) => {
    await seed(1, page, segment);
    expect(await outcome(arrive(exchangeName, { segment, openDate }))).toBe(`joined ${page}`);
  });

  // Requirement 1.18 reads the record before the write paths remove a refused one-day window (release review REL22b-2).
  // Each path is its own case: one test running both would never reach the second when the first fails.
  // With consolidation off the orchestrator returns before it looks for the page, which would pass the count below.
  const CONSOLIDATION_ON = { ENABLE_DATA_CONSOLIDATION: true, CONSOLIDATION_PERCENTAGE: 100, ENABLE_SOURCE_TRACKING: true };
  const ONE_DAY_PATHS = {
    persister: (record: never) => upsertIPO(repo!, record, 'NSE'),
    orchestrator: async (record: never) => {
      const flags = FEATURE_FLAGS as unknown as Record<string, unknown>;
      const before = Object.fromEntries(Object.keys(CONSOLIDATION_ON).map((k) => [k, flags[k]]));
      Object.assign(flags, CONSOLIDATION_ON);
      try {
        const writer = new DataConsolidationOrchestrator(repo!, new FieldSourcesRepository(db as never, null as never), new DataConflictsRepository(db as never, null as never), null);
        const result = await writer.consolidatedUpsertIPO(record, 'NSE');
        // It reports a held record as a result, not as a throw; no other skip is a right answer here.
        if (result.skipped) expect(result.skipReason).toMatch(/^HELD_FOR_REVIEW/);
      } finally {
        Object.assign(flags, before);
      }
    },
  };
  it.each([
    ['persister', 'short', 'Shriram Food'],
    ['persister', 'one-slip', 'Shriran Food Industry'],
    ['orchestrator', 'short', 'Shriram Food'],
    ['orchestrator', 'one-slip', 'Shriran Food Industry'],
  ] as const)('a one-day window on the %s path makes no second page beside the %s-name early page', async (path, _kind, page) => {
    await seed(1, page, 'SME');
    const record = {
      companyName: 'Shriram Food Industry Limited', segment: 'SME', offeringType: 'IPO', status: 'CLOSED',
      openDate: soon, closeDate: soon, priceRangeMin: 100, priceRangeMax: 105,
      sourceKeys: [{ source: 'NSE', keyType: 'NSE_ISSUE', keyValue: 'T255ONEDAY' }],
    } as never;
    try {
      await ONE_DAY_PATHS[path](record).catch((e: unknown) => {
        // A held record is the other right answer; any other failure would pass the count below for nothing.
        if (!(e instanceof IdentityHeldForReviewError)) throw e;
      });
      const pages = (await db!.execute(sql`SELECT count(*)::int AS n FROM ipos WHERE company_name ILIKE 'Shri%'`)) as unknown as { rows: { n: number }[] };
      expect(pages.rows[0].n).toBe(1);
    } finally {
      await db!.execute(sql`DELETE FROM ipos WHERE company_name ILIKE 'Shri%'`);
    }
  });

  it('is off without the switch', async () => {
    delete process.env.ENABLE_EARLY_PAGE_JOIN;
    await seed(1, 'Shriram Food Industry', 'SME');
    expect(await outcome(arrive('Shriram Foods Industry Limited', { openDate: moved }))).toBe('not joined');
  });

  it("does not take another company's record that only shares a common word", async () => {
    await seed(1, 'Transline Technologies', 'MAINBOARD');
    await seed(2, 'Conceptia Technologies', 'SME');
    expect(await outcome(arrive('Aegeus Technologies Limited', { segment: 'MAINBOARD', min: 200, max: 210 }))).toBe('not joined');
    expect(await outcome(arrive('Oneindig Technologies Limited', { min: 70, max: 74 }))).toBe('not joined');
    expect(await outcome(arrive('Transline Technologies Limited', { segment: 'MAINBOARD' }))).toBe('joined Transline Technologies');
  });

  it('creates nothing while a short name cannot be told, lists it, and joins once the data is there', async () => {
    await seed(1, 'Shriran Food Industry', 'SME', { close: null });
    expect(await outcome(arrive('Shriram Food Industry Limited'))).toBe('held');
    expect(await outcome(arrive('Shriram Food Industry Limited'))).toBe('held');
    const logged = await db!.execute(sql`SELECT count(*)::int AS n FROM audit_logs WHERE action_type = 'IDENTITY_HELD_FOR_REVIEW' AND details->>'rule' = 'OD-255 / OD-256'`);
    expect((logged as unknown as { rows: { n: number }[] }).rows[0].n).toBeGreaterThan(0);
    await db!.execute(sql`UPDATE ipos SET close_date = ${closes} WHERE id::text LIKE ${PREFIX + '%'}`);
    expect(await outcome(arrive('Shriram Food Industry Limited'))).toBe('joined Shriran Food Industry');
  });

  it.each([
    ['a different price band', 'Shriran Food Industry Limited', { max: 140, min: 130 }],
    ['another difference on the same segment, dates and band', 'Zenith Agro Processing Limited', {}],
  ])('gives its own page on %s', async (_why, name, over) => {
    await seed(1, 'Shriram Food Industry', 'SME');
    expect(await outcome(arrive(name, over))).toBe('not joined');
  });

  // Review B1 on PR 2425: the older prefix-name and fuzzy-name steps run first and must not overrule the rule.
  const other = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  it.each([
    ['Kamal Foods', 'Kamal Foods Exports Limited', { closeDate: other }, 'not joined'],
    ['Kamal Foods', 'Kamal Foods Exports Limited', { max: 140 }, 'not joined'],
    ['Shriram Food', 'Shriram Food Industry Limited', { closeDate: null }, 'held'],
    ['Krishna Strapping Solutions', 'Krishna Shipping Solutions Limited', {}, 'not joined'],
    ['Shriram Food Industry', 'Shriram Foad Industry Limited', { closeDate: other, max: 140 }, 'not joined'],
  ] as const)('lets no older name step join %s with %s', async (page, name, over, expected) => {
    await seed(1, page, 'SME');
    expect(await outcome(arrive(name, over))).toBe(expected);
  });

  it('holds when two early pages have the same name', async () => {
    await seed(1, 'Oswal Cables', 'SME');
    await seed(2, 'Oswal Cables Ltd', 'SME');
    expect(await outcome(arrive('Oswal Cables Limited', { openDate: moved }))).toBe('held');
  });

  // W5 on PR 2422: the second exchange may send its record after the page has closed or listed.
  const status = (s: string) => db!.execute(sql`UPDATE ipos SET status = ${s} WHERE id::text LIKE ${PREFIX + '%'}`);
  const pages = async () => ((await db!.execute(sql`SELECT count(*)::int AS n FROM ipos WHERE id::text LIKE ${PREFIX + '%'}`)) as unknown as { rows: { n: number }[] }).rows[0].n;
  // Variant names the older name steps cannot bind: before the fix the record went on to create a second page.
  it.each([
    ['CLOSED', 'ICICI Prudential AMC', 'ICICI Prudential Asset Management Company Limited'],
    ['LISTED', 'ICICI Prudential AMC', 'ICICI Prudential Asset Management Company Limited'],
    ['CLOSED', 'Shriram Food Inds', 'Shriram Food Industries Limited'],
    ['LISTED', 'Shriram Food Inds', 'Shriram Food Industries Limited'],
  ])('joins a late second-exchange record to the %s page the other exchange keys: %s', async (s, page, name) => {
    await seed(1, page, 'SME', { symbol: 'SHRIRAM' });
    await status(s);
    expect(await outcome(arrive(name, { source: 'BSE', openDate: moved }))).toBe(`joined ${page}`);
    expect(await pages()).toBe(1);
  });

  it.each(['CLOSED', 'LISTED'])('creates nothing for a late record it cannot judge against a %s page', async (s) => {
    await seed(1, 'Shriram Food', 'SME', { symbol: 'SHRIRAM' });
    await status(s);
    expect(await outcome(arrive('Shriram Food Industry Limited', { source: 'BSE', closeDate: null }))).toBe('held');
  });

  it('joins a late record to a listed page that has no exchange key', async () => {
    await seed(1, 'Shriram Food', 'SME');
    await status('LISTED');
    expect(await outcome(arrive('Shriram Food Industry Limited', { source: 'BSE' }))).toBe('joined Shriram Food');
  });

  it('gives another company its own page beside a listed one with other dates', async () => {
    await seed(1, 'Shriram Food', 'SME', { symbol: 'SHRIRAM' });
    await status('LISTED');
    expect(await outcome(arrive('Shriram Food Industry Limited', { source: 'BSE', openDate: moved }))).toBe('not joined');
  });

  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const listedPage = async (name: string) => {
    await seed(1, name, 'SME', { symbol: 'LATE' });
    await db!.execute(sql`UPDATE ipos SET status = 'LISTED', open_date = ${day(-20)}, close_date = ${day(-18)} WHERE id::text LIKE ${PREFIX + '%'}`);
  };

  it('joins a late record to a listed page whose stored name carries title text', async () => {
    const name = 'Rays of Belief Limited- For Profit Social Enterprise';
    await listedPage(name);
    const late = { source: 'BSE' as const, openDate: day(-20), closeDate: day(-17) };
    expect(await outcome(arrive('Rays of Belief Limited', late))).toBe(`joined ${name}`);
  });

  it('holds a late record with the same name, later dates and another band beside a listed page', async () => {
    await listedPage('Kamal Polyplast');
    const late = { source: 'BSE' as const, openDate: day(30), closeDate: day(33), min: 210, max: 221 };
    expect(await outcome(arrive('Kamal Polyplast Limited', late))).toBe('held');
  });

  it('leaves alone a listed page long past the window whose opening date was never stored', async () => {
    await seed(1, 'Shriram Food', 'SME', { symbol: 'SHRIRAM' });
    await db!.execute(sql`UPDATE ipos SET status = 'LISTED', open_date = NULL, close_date = NULL, listing_date = current_date - 900 WHERE id::text LIKE ${PREFIX + '%'}`);
    expect(await outcome(arrive('Shriram Food Industry Limited', { source: 'BSE' }))).toBe('not joined');
  });

  const holdState = async () => ((await db!.execute(sql`SELECT DISTINCT state FROM identity_holds WHERE reason LIKE '% may be the early page %'`)) as unknown as { rows: { state: string }[] }).rows.map((r) => r.state);
  const listHeld = () => syncHolds(db as never, DEFAULT_IDENTITY_RULES);
  it('closes the hold when the record later joins by any step', async () => {
    await seed(1, 'Shriram Food', 'SME');
    expect(await outcome(arrive('Shriram Food Industry Limited', { closeDate: null, min: 0, max: 0, openDate: undefined }))).toBe('held');
    await listHeld();
    expect(await holdState()).toEqual(['OPEN']);
    expect(await outcome(arrive('Shriram Food Industry Limited'))).toBe('joined Shriram Food');
    expect(await holdState()).toEqual(['RESOLVED']);
  });

  // Requirement 1.18: bracket words are words of the name in every name step, on the same opening date too.
  it.each([
    ['Kwality Pharma (Delhi)', 'Kwality Pharma (Agra) Limited', 130, 'not joined'],
    ['Kwality Pharma (Delhi)', 'Kwality Pharma (Agra) Limited', null, 'not joined'],
    ['Kwality Pharma (Unit Two)', 'Kwality Pharma (Unit Five) Limited', 130, 'not joined'],
    ['Kwality Pharma (Unit Two)', 'Kwality Pharma (Unit Five) Limited', null, 'not joined'],
    ['Kwality Pharma (Delhi) Limited', 'Kwality Pharma (Agra) Limited', null, 'not joined'],
    ['Kwality Pharma (Unit Two) Limited', 'Kwality Pharma (Unit Five) Limited', null, 'not joined'],
    ['Kwality Pharma', 'Kwality Pharma (Exports) Limited', 130, 'not joined'],
    ['Kwality Pharma', 'Kwality Pharma (Exports) Limited', null, 'held'],
    ['Kwality Pharma (Exports)', 'Kwality Pharma Limited', 130, 'not joined'],
    ['Kwality Pharma (Exports)', 'Kwality Pharma Limited', null, 'held'],
  ] as const)('page %s, record %s with cap %s on the same opening date: %s', async (page, record, max, expected) => {
    await seed(1, page, 'SME');
    expect(await outcome(arrive(record, { max }))).toBe(expected);
  });

  it('joins the BSE record to a page the NSE record already joined', async () => {
    await seed(1, 'Shriram Food', 'SME', { symbol: 'SHRIRAM' });
    expect(await outcome(arrive('Shriram Food Industry Limited', { source: 'BSE' }))).toBe('joined Shriram Food');
  });
});
