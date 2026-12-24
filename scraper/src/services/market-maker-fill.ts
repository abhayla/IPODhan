/**
 * `ipo_details.market_maker_shares` for SME IPOs, from the "Issue Size" row of the IPO's own NSE ipo-detail reply.
 * Fill-only: an IPO is a candidate while the column is empty. The step runs about once a day, so reads rotate:
 * the least recently tried row goes first, and rows that keep failing cannot hold the cap. The value is judged by the new-field gate against the
 * stored issue size and cap, and written fill-only under the admin hold with an NSE source row, both or neither.
 * BSE's detail API prints no market maker figure, so a BSE-only SME issue is not a candidate here.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { canonicalNseSeries } from '../utils/nse-series.js';
import { gateNewFields } from '@ipodhan/shared/write-path';
import { parseNseDetailFields } from '../scrapers/nse-detail-fields.js';
import { fetchNSEIPODetailPayload } from '../scrapers/nse-api-client.js';
import { FieldSourcesRepository, IPORepository } from '@ipodhan/shared';

export const MARKET_MAKER_READS_PER_CYCLE = 5;
/** Shorter than the daily step, so the next day may retry; a rerun on the same day reads nothing twice. */
const REREAD_AFTER_MS = 20 * 60 * 60 * 1000;
const TRIED_MEMO_SECONDS = 90 * 24 * 60 * 60;
/** Reads a run that upcoming and open issues may take before closed ones get a turn. */
const LIVE_FIRST_READS = MARKET_MAKER_READS_PER_CYCLE - 1;

export interface MarketMakerCandidate {
  id: string;
  slug: string;
  companyName: string;
  /** ACTIVE NSE_ISSUE key values, "SYMBOL|SERIES" (OD-85). */
  nseIssueKeys: string[];
  openDate: unknown;
  closeDate: unknown;
  issueSize: number | null;
  priceMax: number | null;
}

export interface MarketMakerFillDeps {
  loadCandidates(): Promise<MarketMakerCandidate[]>;
  /** Epoch ms of the last read attempt; null when never tried. */
  lastTriedAt(ipoId: string): Promise<number | null>;
  markTried(ipoId: string, at: number): Promise<void>;
  now?: () => number;
  fetchDetail(symbol: string, series: 'EQ' | 'SME'): Promise<unknown>;
  parse?: typeof parseNseDetailFields;
  write(ipoId: string, shares: number, url: string): Promise<{ written: boolean; reason?: string }>;
  logger: { info(o: unknown, m: string): void; warn(o: unknown, m: string): void };
}

export interface MarketMakerFillSummary {
  candidates: number;
  read: number;
  filledIds: string[];
  notPrinted: string[];
  refused: Array<{ slug: string; reason: string }>;
  failed: Array<{ slug: string; cause: string }>;
  /** Every read failed, or most of three or more (site down, blocked): the step fails. */
  systemicFailure: boolean;
}

/**
 * Least recently tried first (never tried counts as oldest; ties keep the newest open date). Upcoming and open
 * issues lead, but one read a run is left for closed ones.
 */
async function inReadOrder(all: MarketMakerCandidate[], deps: MarketMakerFillDeps): Promise<MarketMakerCandidate[]> {
  const now = (deps.now ?? Date.now)();
  const today = istDayIso(new Date(now));
  const due = (await Promise.all(all.map(async (c) => ({ c, last: (await deps.lastTriedAt(c.id)) ?? 0 }))))
    .filter((r) => now - r.last >= REREAD_AFTER_MS)
    .sort((a, b) => a.last - b.last)
    .map((r) => r.c);
  const isLive = (c: MarketMakerCandidate) => !c.closeDate || String(c.closeDate).slice(0, 10) >= today;
  const live = due.filter(isLive);
  const closed = due.filter((c) => !isLive(c));
  return [...live.slice(0, LIVE_FIRST_READS), ...closed.slice(0, 1), ...live.slice(LIVE_FIRST_READS), ...closed.slice(1)];
}

/** The NSE read a row supports: one NSE key, and an issue size and cap to judge the answer against. */
function nseRead(c: MarketMakerCandidate): { symbol: string; series: 'EQ' | 'SME' } | null {
  const [symbol, rawSeries] = (c.nseIssueKeys.length === 1 ? c.nseIssueKeys[0] : '').split('|');
  const series = canonicalNseSeries(rawSeries);
  return symbol && series !== null && c.issueSize && c.priceMax ? { symbol, series } : null;
}

export async function runMarketMakerFillJob(deps: MarketMakerFillDeps): Promise<MarketMakerFillSummary> {
  const parse = deps.parse ?? parseNseDetailFields;
  const s: MarketMakerFillSummary = { candidates: 0, read: 0, filledIds: [], notPrinted: [], refused: [], failed: [], systemicFailure: false };
  const all = await deps.loadCandidates();
  s.candidates = all.length;
  // Unreadable rows leave before ordering: never stamped, they would sort as never tried and hold the closed turn.
  for (const c of await inReadOrder(all.filter((row) => nseRead(row) !== null), deps)) {
    if (s.read >= MARKET_MAKER_READS_PER_CYCLE) break;
    const { symbol, series } = nseRead(c)!;
    s.read++;
    try {
      // Before the read, so a read or write that throws still goes to the back of the queue.
      await deps.markTried(c.id, (deps.now ?? Date.now)());
      const reply = parse(await deps.fetchDetail(symbol, series), symbol, c.companyName, {
        series, storedOpenDate: c.openDate, storedCloseDate: c.closeDate,
      });
      if (reply.kind !== 'ok') {
        s.refused.push({ slug: c.slug, reason: reply.kind === 'identity_mismatch' ? reply.cause : 'empty ipo-detail reply' });
        continue;
      }
      const answer = reply.fields.marketMakerShares;
      if ('absent' in answer) { s.notPrinted.push(c.slug); continue; }
      if ('error' in answer) { s.refused.push({ slug: c.slug, reason: answer.error }); continue; }
      const shares = answer.value as number;
      const url = `https://www.nseindia.com/market-data/issue-information?symbol=${encodeURIComponent(symbol)}&series=${series}`;
      const verdict = gateNewFields({
        door: 'market-maker-fill', source: 'NSE',
        cells: { market_maker_shares: { status: 'STATED', value: shares } },
        link: url,
        // app-clock-ok: validator input only, never stored or compared with a database time
        readAt: new Date().toISOString(),
        context: { segment: 'SME', issueSizeInr: c.issueSize!, priceMax: c.priceMax! },
        today: istDayIso(),
      }).market_maker_shares;
      // The gate only reports; this door refuses.
      if (!verdict.ok) { s.refused.push({ slug: c.slug, reason: verdict.issues.map((i) => i.message).join('; ') }); continue; }
      const result = await deps.write(c.id, shares, url);
      if (result.written) s.filledIds.push(c.id);
      else s.refused.push({ slug: c.slug, reason: result.reason ?? 'not written' });
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      s.failed.push({ slug: c.slug, cause });
      deps.logger.warn({ ipoId: c.id, slug: c.slug, cause }, 'Market maker shares fill: failed');
    }
  }
  s.systemicFailure = s.failed.length > 0
    && (s.failed.length === s.read || (s.read >= 3 && s.failed.length * 2 >= s.read));
  if (s.read > 0 || s.failed.length > 0) deps.logger.info({ ...s }, 'Market maker shares fill');
  return s;
}

/**
 * SME IPOs with an NSE key whose portion is empty, or was read from an offer document (the exchange is
 * asked first, so its figure replaces the document's), newest open date first. Hidden rows are left alone.
 */
export async function loadMarketMakerCandidates(db: any): Promise<MarketMakerCandidate[]> {
  const rows: any[] = await db
    .select({
      id: schema.ipos.id, slug: schema.ipos.slug, companyName: schema.ipos.companyName,
      openDate: schema.ipos.openDate, closeDate: schema.ipos.closeDate,
      issueSize: schema.ipos.issueSize, priceMax: schema.ipos.priceRangeMax,
    })
    .from(schema.ipos)
    .leftJoin(schema.ipoDetails, eq(schema.ipoDetails.ipoId, schema.ipos.id))
    .where(and(
      eq(schema.ipos.segment, 'SME'),
      isNull(schema.ipos.hiddenAt),
      or(
        isNull(schema.ipoDetails.marketMakerShares),
        // Documents are recorded as DRHP whatever their type. A Chittorgarh fill (D94, last rank) gives way too.
        sql`exists (select 1 from ${schema.fieldSources} fs where fs.ipo_id = ${schema.ipos.id} and fs.table_name = 'ipo_details' and fs.field_name = 'marketMakerShares' and fs.source in ('DRHP', 'CHITTORGARH'))`
      ),
      ne(schema.ipos.status, 'WITHDRAWN'),
    ));
  if (rows.length === 0) return [];
  const keys: any[] = await db
    .select({ ipoId: schema.ipoSourceKeys.ipoId, keyValue: schema.ipoSourceKeys.keyValue })
    .from(schema.ipoSourceKeys)
    .where(and(
      inArray(schema.ipoSourceKeys.ipoId, rows.map((r) => r.id)),
      eq(schema.ipoSourceKeys.source, 'NSE'),
      eq(schema.ipoSourceKeys.keyType, 'NSE_ISSUE'),
      eq(schema.ipoSourceKeys.state, 'ACTIVE'),
    ));
  return rows
    .map((r) => ({
      ...r,
      issueSize: r.issueSize == null ? null : Number(r.issueSize),
      priceMax: r.priceMax == null ? null : Number(r.priceMax),
      nseIssueKeys: keys.filter((k) => k.ipoId === r.id).map((k) => k.keyValue),
    }))
    .filter((r) => r.nseIssueKeys.length > 0)
    .sort((a, b) => String(b.openDate ?? '').localeCompare(String(a.openDate ?? '')));
}

/**
 * The shared child-row writer (holds, hidden rows, insert when there is no details row yet) plus an NSE source
 * row, in one transaction: a failed source row rolls the value back, so the column stays empty and the IPO is a
 * candidate again. Not the consolidator in front of it: ENABLE_CHILD_TABLE_CONSOLIDATION is off on production, so that door
 * would write nothing there. What it may write over comes from the candidate query.
 */
export function makeMarketMakerFillDeps(db: any, redis: any, logger: MarketMakerFillDeps['logger']): MarketMakerFillDeps {
  const fieldSources = new FieldSourcesRepository(db, redis);
  const tried = (id: string) => `market-maker-fill:last-tried:${id}`;
  return {
    loadCandidates: () => loadMarketMakerCandidates(db),
    lastTriedAt: async (id) => Number(await redis.get(tried(id))) || null,
    markTried: async (id, at) => { await redis.set(tried(id), String(at), 'EX', TRIED_MEMO_SECONDS); },
    fetchDetail: fetchNSEIPODetailPayload,
    write: (ipoId, shares, url) => db.transaction(async (tx: any) => {
      const result = await new IPORepository(tx, redis).writeChildRowFields('ipo_details', ipoId, '', { marketMakerShares: shares }, 'NSE');
      if (result.written === false) return { written: false, reason: result.reason };
      await fieldSources.withDb(tx).trackFieldUpdate({
        ipoId, tableName: 'ipo_details', fieldName: 'marketMakerShares', source: 'NSE', confidence: 100,
        dataLineage: { method: 'NSE_IPO_DETAIL_ISSUE_SIZE', url }, updatedBy: 'NSE_MARKET_MAKER_FILL',
      } as never);
      return { written: true };
    }),
    logger,
  };
}
