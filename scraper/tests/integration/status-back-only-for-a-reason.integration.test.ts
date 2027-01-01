import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { Pool } from 'pg';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, inArray } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@ipodhan/shared/repositories';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

/**
 * Requirement 9.2: a status goes back (closed to open, open to upcoming) only when NSE or BSE moved its own
 * date later. Saved real exchange answers go through the real fetchers, mappers, the data job's write door,
 * the live dates job and the status updater; only the HTTP answer and the clock are replaced.
 */
vi.hoisted(() => {
  Object.assign(process.env, { ENABLE_DATA_CONSOLIDATION: 'true', CONSOLIDATION_PERCENTAGE: '100', ENABLE_SOURCE_TRACKING: 'true', ENABLE_CONFLICT_DETECTION: 'true' });
});

const DATABASE_URL = process.env.DATABASE_URL;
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

const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] };

let pool: Pool;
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
    pool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });
    db = drizzle(pool, { schema });
    vi.stubGlobal('fetch', async (input: unknown) => stubFetch(input));
  });
  afterAll(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (db) await remove();
    await pool?.end();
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
      for (const who of first) id = await dataJobWrite(who === 'EXCHANGE' ? c.exchange : who, undefined, id);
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
      const before = await db.select().from(schema.fieldSources).where(eq(schema.fieldSources.ipoId, id));
      console.log('STORED_FIRST', c.type, first, before.find((r) => r.fieldName === 'closeDate')?.source);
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
      console.log('LATER_CLOSE', c.type, source, JSON.stringify(await stored(id)));
      expect((await stored(id)).status).toBe(before.status);
    });

    it.each(['CHITTORGARH', 'DRHP'] as const)('a later open date from %s leaves an open IPO open', async (source) => {
      at('2026-09-30');
      const id = await dataJobWrite(c.exchange);
      await ladder(new Date());
      await dataJobWrite(source, { openDate: '2026-10-01', closeDate: '2026-10-06', status: 'UPCOMING' }, id);
      await ladder(at('2026-09-30', '11:30'));
      console.log('LATER_OPEN', c.type, source, JSON.stringify(await stored(id)));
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
