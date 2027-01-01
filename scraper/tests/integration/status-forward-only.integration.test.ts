/**
 * #1256 on the REAL write path: DataConsolidationService with the REAL FieldSourcesRepository and
 * DataConflictsRepository against `ipodhan_test`. Nothing here hand-inserts the previous value the
 * ladder reads — it is whatever the consolidation write records.
 *
 * Spec row 8 (`status`): "never regresses without an ADMIN row"; OD-83 / §2.9: an exchange moving
 * the window later (a relaunch) is the one sanctioned way back. The rule is ONE implementation,
 * packages/shared/src/utils/ipo-status-ladder.ts, used by the web ladder and this consolidation.
 *
 *   DATABASE_URL=postgresql://ipodhan_app:<pw>@127.0.0.1:15432/ipodhan_test \
 *     npx vitest run --config vitest.integration.config.ts tests/integration/status-forward-only.integration.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, inArray } from 'drizzle-orm';
// Relative imports, not the `@ipodhan/shared` alias — a worktree's junctioned node_modules can
// resolve the alias to the main checkout's copy.
import * as schema from '../../../packages/shared/src/db/schema';
import { FieldSourcesRepository } from '../../../packages/shared/src/repositories/field-sources-repository';
import { DataConflictsRepository } from '../../../packages/shared/src/repositories/data-conflicts-repository';
import {
  decideBackwardMove,
  LADDER_EVIDENCE_FIELDS,
  type StatusEvidence,
} from '../../../packages/shared/src/utils/ipo-status-ladder';
import { DataConsolidationService, BACKWARD_STATUS_KEPT } from '../../src/services/data-consolidation-service';
import { FEATURE_FLAGS } from '../../src/config/feature-flags';
import { IPORepository } from '../../../packages/shared/src/repositories';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const DATABASE_URL = process.env.DATABASE_URL;
const IPO_ID = '00000000-0000-4000-8000-000000001256';
const STAMP = '2026-09-21 12:15:00'; // 17:45 IST, the close day

const noRedis = {
  get: async () => null,
  set: async () => 'OK',
  setex: async () => 'OK',
  del: async () => 0,
  keys: async () => [],
  scan: async () => ['0', []],
} as never;

let pool: Pool | null = null;
let service: DataConsolidationService | null = null;
const savedFlags: Record<string, unknown> = {};

type Seed = { status: string; openDate?: string; closeDate?: string; listingDate?: string | null };

async function seed(row: Seed, fields: Array<[string, string]>) {
  const p = pool!;
  await p.query('DELETE FROM field_sources WHERE ipo_id = $1', [IPO_ID]);
  await p.query('DELETE FROM data_conflicts WHERE ipo_id = $1', [IPO_ID]);
  await p.query('DELETE FROM ipos WHERE id = $1', [IPO_ID]);
  await p.query(
    `INSERT INTO ipos (id, company_name, slug, category, status, segment, listing_exchanges, open_date, close_date, listing_date)
     VALUES ($1, 'Forward Only Fixture Ltd.', 'forward-only-fixture-ltd', 'MAINBOARD', $2, 'MAINBOARD', '["NSE","BSE"]', $3, $4, $5)`,
    [IPO_ID, row.status, row.openDate ?? '2026-09-17', row.closeDate ?? '2026-09-21', row.listingDate ?? null]
  );
  for (const [fieldName, source] of fields) {
    await p.query(
      `INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, updated_at, created_at)
       VALUES ($1, 'ipos', '', $2, $3, 90, $4, $4)`,
      [IPO_ID, fieldName, source, STAMP]
    );
  }
}

const existing = (row: Seed) => ({
  status: row.status,
  segment: 'MAINBOARD',
  listingExchanges: ['NSE', 'BSE'],
  openDate: row.openDate ?? '2026-09-17',
  closeDate: row.closeDate ?? '2026-09-21',
  listingDate: row.listingDate ?? null,
});

/** The same rows, same columns, the web ladder's `dbEvidenceLoader` reads. */
async function ladderEvidence(): Promise<StatusEvidence[]> {
  const r = await pool!.query(
    `SELECT field_name AS "fieldName", source::text AS source, previous_value AS "previousValue",
            previous_source::text AS "previousSource", updated_at AS "updatedAt"
       FROM field_sources WHERE ipo_id = $1 AND table_name = 'ipos' AND row_key = '' AND field_name = ANY($2)`,
    [IPO_ID, [...LADDER_EVIDENCE_FIELDS]]
  );
  return r.rows.map((x) => ({ ...x, updatedAt: new Date(x.updatedAt) }));
}

async function statusConflicts(): Promise<Array<{ source2: string; value2: string; reason: string }>> {
  const r = await pool!.query(
    `SELECT source2::text AS source2, value2, resolution_reason AS reason
       FROM data_conflicts WHERE ipo_id = $1 AND field_name = 'status'`,
    [IPO_ID]
  );
  return r.rows;
}

const field = (result: { fieldResults: Array<{ fieldName: string }> }, name: string) =>
  result.fieldResults.find((f) => f.fieldName === name) as
    | { fieldName: string; finalValue: unknown; conflictReason?: string }
    | undefined;

beforeAll(async () => {
  if (!DATABASE_URL) return;
  pool = new Pool({ connectionString: DATABASE_URL, max: 2, options: '-c timezone=UTC' });
  const currentDb = (await pool.query('select current_database()')).rows[0].current_database as string;
  if (currentDb !== 'ipodhan_test') {
    throw new Error(`Refusing to run: connected to '${currentDb}', not 'ipodhan_test'.`);
  }
  const db = drizzle(pool, { schema });
  service = new DataConsolidationService(
    new FieldSourcesRepository(db as never, noRedis) as never,
    new DataConflictsRepository(db as never, noRedis) as never
  );
}, 30000);

afterAll(async () => {
  for (const [k, v] of Object.entries(savedFlags)) (FEATURE_FLAGS as never as Record<string, unknown>)[k] = v;
  if (!pool) return;
  const db = drizzle(pool, { schema });
  await db.delete(schema.fieldSources).where(eq(schema.fieldSources.ipoId, IPO_ID));
  await db.delete(schema.dataConflicts).where(eq(schema.dataConflicts.ipoId, IPO_ID));
  await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));
  await pool.end();
}, 30000);

beforeEach(() => {
  const f = FEATURE_FLAGS as never as Record<string, unknown>;
  for (const k of ['ENABLE_DATA_CONSOLIDATION', 'ENABLE_SOURCE_TRACKING', 'ENABLE_CONFLICT_DETECTION', 'CONSOLIDATION_PERCENTAGE']) {
    if (!(k in savedFlags)) savedFlags[k] = f[k];
  }
  f.ENABLE_DATA_CONSOLIDATION = true;
  f.ENABLE_SOURCE_TRACKING = true;
  f.ENABLE_CONFLICT_DETECTION = true;
  f.CONSOLIDATION_PERCENTAGE = 100;
});

describe.skipIf(!DATABASE_URL)('#1256 status is forward-only on every writer (ipodhan_test)', () => {
  it('1: NSE extends the close date it already owns -> the real write records the old date, and the ladder may reopen', async () => {
    const row: Seed = { status: 'CLOSED', closeDate: '2026-09-21' };
    await seed(row, [['status', 'CHITTORGARH'], ['closeDate', 'NSE']]);
    const result = await service!.consolidateIPOData({
      ipoId: IPO_ID, tableName: 'ipos', source: 'NSE', confidence: 90,
      incomingData: { closeDate: '2026-09-24' },
      existingData: existing(row),
      scrapedAt: new Date('2026-09-22T04:30:00Z'),
    });
    expect(field(result, 'closeDate')?.finalValue).toBe('2026-09-24');

    const closeRow = (await ladderEvidence()).find((e) => e.fieldName === 'closeDate');
    expect(closeRow).toMatchObject({ source: 'NSE', previousValue: '2026-09-21', previousSource: 'NSE' });

    // The orchestrator stores the decided value; the ladder then reads the stored date.
    await pool!.query('UPDATE ipos SET close_date = $2 WHERE id = $1', [IPO_ID, '2026-09-24']);
    const decision = decideBackwardMove(
      'CLOSED',
      'OPEN',
      { openDate: '2026-09-17', closeDate: '2026-09-24', listingDate: null },
      await ladderEvidence()
    );
    expect(decision).toEqual({ allowed: true, reason: 'relaunch: NSE moved closeDate 2026-09-21 -> 2026-09-24' });
  });

  it('2: CHITTORGARH reports its own status backwards (CLOSED -> OPEN), no date moved -> the consolidation keeps CLOSED', async () => {
    const row: Seed = { status: 'CLOSED' };
    await seed(row, [['status', 'CHITTORGARH'], ['closeDate', 'NSE']]);
    const result = await service!.consolidateIPOData({
      ipoId: IPO_ID, tableName: 'ipos', source: 'CHITTORGARH', confidence: 60,
      incomingData: { status: 'OPEN' },
      existingData: existing(row),
      scrapedAt: new Date('2026-09-22T04:30:00Z'),
    });
    expect(field(result, 'status')).toMatchObject({ finalValue: 'CLOSED', conflictReason: BACKWARD_STATUS_KEPT });
    // Same source contradicting itself: logged, never a data_conflicts row (T-286).
    expect(await statusConflicts()).toEqual([]);
  });

  it('3: NSE reports its own status backwards with the close date unchanged -> kept CLOSED', async () => {
    const row: Seed = { status: 'CLOSED' };
    await seed(row, [['status', 'NSE'], ['closeDate', 'NSE']]);
    const result = await service!.consolidateIPOData({
      ipoId: IPO_ID, tableName: 'ipos', source: 'NSE', confidence: 90,
      incomingData: { status: 'OPEN', closeDate: '2026-09-21' },
      existingData: existing(row),
      scrapedAt: new Date('2026-09-22T04:30:00Z'),
    });
    expect(field(result, 'status')).toMatchObject({ finalValue: 'CLOSED', conflictReason: BACKWARD_STATUS_KEPT });
  });

  it('4: NSE sends "Open" with its own later close date in the same payload (relaunch) -> OPEN is written', async () => {
    const row: Seed = { status: 'CLOSED' };
    await seed(row, [['status', 'NSE'], ['closeDate', 'NSE']]);
    const result = await service!.consolidateIPOData({
      ipoId: IPO_ID, tableName: 'ipos', source: 'NSE', confidence: 90,
      incomingData: { status: 'OPEN', closeDate: '2026-09-24' },
      existingData: existing(row),
      scrapedAt: new Date('2026-09-22T04:30:00Z'),
    });
    expect(field(result, 'status')?.finalValue).toBe('OPEN');
    expect(field(result, 'closeDate')?.finalValue).toBe('2026-09-24');
    expect(await statusConflicts()).toEqual([]);
  });

  it('5: NSE later close date over a CHITTORGARH-owned date is a takeover, not a relaunch -> kept CLOSED', async () => {
    const row: Seed = { status: 'CLOSED' };
    await seed(row, [['status', 'NSE'], ['closeDate', 'CHITTORGARH']]);
    const result = await service!.consolidateIPOData({
      ipoId: IPO_ID, tableName: 'ipos', source: 'NSE', confidence: 90,
      incomingData: { status: 'OPEN', closeDate: '2026-09-24' },
      existingData: existing(row),
      scrapedAt: new Date('2026-09-22T04:30:00Z'),
    });
    expect(field(result, 'status')?.finalValue).toBe('CLOSED');
  });

  it('6: LISTED never goes back to CLOSED from a scraped source', async () => {
    const row: Seed = { status: 'LISTED', listingDate: '2026-09-24' };
    await seed(row, [['status', 'NSE'], ['listingDate', 'NSE']]);
    const result = await service!.consolidateIPOData({
      ipoId: IPO_ID, tableName: 'ipos', source: 'BSE', confidence: 90,
      incomingData: { status: 'CLOSED' },
      existingData: existing(row),
      scrapedAt: new Date('2026-09-25T04:30:00Z'),
    });
    expect(field(result, 'status')).toMatchObject({ finalValue: 'LISTED', conflictReason: BACKWARD_STATUS_KEPT });
    expect(await statusConflicts()).toEqual([{ source2: 'BSE', value2: 'CLOSED', reason: BACKWARD_STATUS_KEPT }]);
  });

  it('7: forward moves are untouched (CLOSED -> LISTED from NSE is written)', async () => {
    const row: Seed = { status: 'CLOSED', listingDate: '2026-09-24' };
    await seed(row, [['status', 'NSE']]);
    const result = await service!.consolidateIPOData({
      ipoId: IPO_ID, tableName: 'ipos', source: 'NSE', confidence: 90,
      incomingData: { status: 'LISTED' },
      existingData: existing(row),
      scrapedAt: new Date('2026-09-24T06:30:00Z'),
    });
    expect(field(result, 'status')?.finalValue).toBe('LISTED');
  });
});

/**
 * Requirement 9.2: a status goes back (closed to open, open to upcoming) only when NSE or BSE moved its own
 * date later. Saved real exchange answers go through the real fetchers, mappers, the data job's write door,
 * the live dates job and the status updater; only the HTTP answer and the clock are replaced.
 */
vi.hoisted(() => {
  Object.assign(process.env, { ENABLE_DATA_CONSOLIDATION: 'true', CONSOLIDATION_PERCENTAGE: '100', ENABLE_SOURCE_TRACKING: 'true', ENABLE_CONFLICT_DETECTION: 'true' });
});

const saved = (p: string) => JSON.parse(readFileSync(path.resolve(__dirname, '../fixtures', p), 'utf8'));
const NSE_LIST = saved('nse/ipo-current-issue.live-2026-10-03.json') as Array<Record<string, string>>;
const BSE_BOARD = saved('bse/bse-board-2026-10-02.json');
const BSE_DETAIL = saved('bse/bse-detail-8015-2026-10-02.json');

/** What the stubbed exchanges answer right now: the saved answer, with only one issue's dates changed. */
const answer = { open: '2026-09-30', close: '2026-10-05' };
const iso = (d: string) => `${d}T00:00:00`;
const nseDay = (d: string) => `${d.slice(8)}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]}-${d.slice(0, 4)}`;
const arrayOf = (j: unknown): Array<Record<string, unknown>> => (Array.isArray(j) ? j : (Object.values(j as object).find(Array.isArray) as never));

interface Case { type: string; exchange: 'NSE' | 'BSE'; key: string; segment: 'MAINBOARD' | 'SME' }
const CASES: Case[] = [
  { type: 'mainboard (NSE)', exchange: 'NSE', key: 'VNL', segment: 'MAINBOARD' },
  { type: 'NSE SME', exchange: 'NSE', key: 'EVENTIONS', segment: 'SME' },
  { type: 'BSE SME', exchange: 'BSE', key: '8015', segment: 'SME' },
];
let current: Case = CASES[0];

function stubFetch(input: unknown): Response {
  const url = String((input as { url?: string })?.url ?? input);
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (url.includes('ipo-current-issue')) {
    return json(NSE_LIST.filter((r) => r.symbol === current.key).map((r) => ({ ...r, issueStartDate: nseDay(answer.open), issueEndDate: nseDay(answer.close) })));
  }
  if (url.includes('IPO_HomePageDetail')) {
    return json({ Table: arrayOf(BSE_BOARD).filter((r) => current.exchange === 'BSE' && String(r.IPO_NO) === current.key).map((r) => ({ ...r, Start_Dt: iso(answer.open), End_Dt: iso(answer.close) })) });
  }
  if (url.includes('GetMkt_ISSUE_BBS_IPO')) return json(BSE_DETAIL);
  if (url.includes('bseindia.com')) return json({ Table: [] });
  if (url.includes('nseindia.com')) return new Response('[]', { status: 200, headers: { 'set-cookie': 'nsit=test', 'content-type': 'application/json' } });
  throw new Error(`unexpected request in a saved-answer run: ${url}`);
}


let exchangePool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
const repo = () => new IPORepository(db as never, noRedis as never);
const created: string[] = [];

/** 11:00 IST on the given day: inside bidding hours. */
const at = (day: string, time = '11:00') => {
  const now = new Date(`${day}T${time}:00+05:30`);
  vi.setSystemTime(now);
  return now;
};

async function exchangeRecord() {
  if (current.exchange === 'NSE') {
    const { fetchCurrentIssueList } = await import('../../src/scrapers/nse-api-client');
    const [row] = await fetchCurrentIssueList();
    return row;
  }
  const { fetchBSEBoard, fetchBSEDetail, mapBSEToScrapedIPO } = await import('../../src/scrapers/bse-api-scraper');
  const [row] = await fetchBSEBoard();
  return mapBSEToScrapedIPO(row, (await fetchBSEDetail(Number(current.key)))!);
}

/** One data job write of one source's record, through the same door the data job uses. */
async function dataJobWrite(source: 'NSE' | 'BSE' | 'CHITTORGARH' | 'DRHP', record?: Record<string, unknown>, id?: string) {
  const { createConsolidationOrchestrator, buildConsolidationDeps } = await import('../../src/services/consolidation-factory');
  const orchestrator = createConsolidationOrchestrator(repo(), buildConsolidationDeps(db as never, noRedis as never), noRedis as never);
  const rec = { ...(await exchangeRecord()), segment: current.segment, offeringType: 'IPO', ...record };
  // A document never states the status (write rule E-1), so a document record carries none.
  if (source === 'DRHP') delete (rec as { status?: unknown }).status;
  const found = id ? await repo().findByIdUncached(id) : null;
  const result = await orchestrator.consolidatedUpsertIPO(rec as never, source, 100, found as never);
  if (!created.includes(result.ipoId)) created.push(result.ipoId);
  return result.ipoId;
}

async function ladder(now: Date) {
  const { updateIPOStatuses } = await import('../../../web/lib/services/status-updater-service');
  await updateIPOStatuses({ now });
}

async function liveJob(now: Date) {
  const { runLiveDates } = await import('../../src/scheduler/live-dates-status');
  const { buildLiveDatesDeps } = await import('../../src/scheduler/live-dates-wiring');
  const summary = await runLiveDates(buildLiveDatesDeps(), now);
  expect(summary.failures).toEqual([]);
  return summary;
}

async function closeDateSource(id: string) {
  const rows = await db.select().from(schema.fieldSources).where(eq(schema.fieldSources.ipoId, id));
  return rows.find((r) => r.fieldName === 'closeDate')?.source;
}

async function stored(id: string) {
  const [r] = await db.select().from(schema.ipos).where(eq(schema.ipos.id, id));
  return { status: r.status, openDate: r.openDate, closeDate: r.closeDate };
}

async function remove() {
  const rows = await db.select({ id: schema.ipos.id }).from(schema.ipos);
  const ids = rows.map((r) => r.id).filter((id) => created.includes(id));
  if (!ids.length) return;
  await db.delete(schema.dataConflicts).where(inArray(schema.dataConflicts.ipoId, ids));
  await db.delete(schema.fieldSources).where(inArray(schema.fieldSources.ipoId, ids));
  await db.delete(schema.ipos).where(inArray(schema.ipos.id, ids));
}

describe.skipIf(!DATABASE_URL)('requirement 9.2: a status goes back only for a reason (ipodhan_test)', () => {
  beforeAll(async () => {
    exchangePool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });
    db = drizzle(exchangePool, { schema });
    vi.stubGlobal('fetch', async (input: unknown) => stubFetch(input));
  });
  afterAll(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (db) await remove();
    await exchangePool?.end();
  });
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await remove();
    Object.assign(answer, { open: '2026-09-30', close: '2026-10-05' });
  });

  describe.each(CASES)('$type', (c) => {
    beforeEach(() => {
      current = c;
    });

    /** On the close day the exchange states the window and the row is OPEN; the next morning it is CLOSED. */
    async function closedAfterExchangeDates(first: Array<'CHITTORGARH' | 'EXCHANGE'> = ['EXCHANGE']) {
      at('2026-10-05');
      let id: string | undefined;
      for (const who of first) {
        if (who === 'EXCHANGE') id = await dataJobWrite(c.exchange, undefined, id);
        else {
          // A document never creates a row: a website row, then its dates relabelled as the document's.
          id = await dataJobWrite('CHITTORGARH', undefined, id);
          if (who === 'DRHP') await db.update(schema.fieldSources).set({ source: 'DRHP' } as never).where(eq(schema.fieldSources.ipoId, id));
          expect(await closeDateSource(id)).toBe(who);
        }
      }
      await ladder(new Date());
      expect(await stored(id!)).toEqual({ status: 'OPEN', openDate: '2026-09-30', closeDate: '2026-10-05' });
      await ladder(at('2026-10-06', '10:00'));
      expect((await stored(id!)).status).toBe('CLOSED');
      return id!;
    }

    it('the exchange moves its close date later: closed goes back to open', async () => {
      const id = await closedAfterExchangeDates();
      answer.close = '2026-10-07';
      await dataJobWrite(c.exchange, undefined, id);
      await ladder(at('2026-10-06', '10:30'));
      expect(await stored(id)).toEqual({ status: 'OPEN', openDate: '2026-09-30', closeDate: '2026-10-07' });
    });

    it.each(['CHITTORGARH', 'DRHP'] as const)('%s stored the date first, then the exchange extends: closed goes back to open', async (first) => {
      const id = await closedAfterExchangeDates([first, 'EXCHANGE']);
      answer.close = '2026-10-07';
      await dataJobWrite(c.exchange, undefined, id);
      await ladder(at('2026-10-06', '10:30'));
      expect(await stored(id)).toEqual({ status: 'OPEN', openDate: '2026-09-30', closeDate: '2026-10-07' });
    });

    it('the exchange moves its open date later: the live job turns open back to upcoming', async () => {
      at('2026-09-30');
      const id = await dataJobWrite(c.exchange);
      await ladder(new Date());
      expect((await stored(id)).status).toBe('OPEN');
      Object.assign(answer, { open: '2026-10-01', close: '2026-10-06' });
      await liveJob(at('2026-09-30', '11:30'));
      await ladder(new Date());
      expect(await stored(id)).toEqual({ status: 'UPCOMING', openDate: '2026-10-01', closeDate: '2026-10-06' });
    });

    it('the exchange moves its open date later: the data job and updater turn open back to upcoming', async () => {
      at('2026-09-30');
      const id = await dataJobWrite(c.exchange);
      await ladder(new Date());
      Object.assign(answer, { open: '2026-10-01', close: '2026-10-06' });
      at('2026-09-30', '11:30');
      await dataJobWrite(c.exchange, undefined, id);
      await ladder(new Date());
      expect(await stored(id)).toEqual({ status: 'UPCOMING', openDate: '2026-10-01', closeDate: '2026-10-06' });
    });

    it('closed on the close day, the exchange extends: the live job turns it back to open in the same wake', async () => {
      at('2026-10-05');
      const id = await dataJobWrite(c.exchange);
      await db.update(schema.ipos).set({ status: 'CLOSED' } as never).where(eq(schema.ipos.id, id));
      answer.close = '2026-10-07';
      await liveJob(at('2026-10-05', '12:00'));
      expect(await stored(id)).toEqual({ status: 'OPEN', openDate: '2026-09-30', closeDate: '2026-10-07' });
    });

    it.each(['CHITTORGARH', 'DRHP'] as const)('a later close date from %s changes no status', async (source) => {
      const id = await closedAfterExchangeDates();
      const before = await stored(id);
      await dataJobWrite(source, { closeDate: '2026-10-07', status: 'OPEN' }, id);
      await ladder(at('2026-10-06', '10:30'));
      expect((await stored(id)).status).toBe(before.status);
    });

    it.each(['CHITTORGARH', 'DRHP'] as const)('a later open date from %s leaves an open IPO open', async (source) => {
      at('2026-09-30');
      const id = await dataJobWrite(c.exchange);
      await ladder(new Date());
      await dataJobWrite(source, { openDate: '2026-10-01', closeDate: '2026-10-06', status: 'UPCOMING' }, id);
      await ladder(at('2026-09-30', '11:30'));
      expect((await stored(id)).status).toBe('OPEN');
    });

    it('a listed IPO stays listed when the exchange answers with a later close date', async () => {
      at('2026-10-05');
      const id = await dataJobWrite(c.exchange);
      await db.update(schema.ipos).set({ status: 'LISTED', listingDate: '2026-10-08' } as never).where(eq(schema.ipos.id, id));
      answer.close = '2026-10-12';
      at('2026-10-09', '10:00');
      await dataJobWrite(c.exchange, undefined, id);
      await liveJob(new Date());
      await ladder(new Date());
      expect((await stored(id)).status).toBe('LISTED');
    });
  });
});
