/**
 * `ipo_details.market_maker_shares` for SME IPOs, from the "Issue Size" row of the IPO's own NSE ipo-detail reply.
 * Fill-only: an IPO is a candidate while the column is empty. The value is judged by the new-field gate against the
 * stored issue size and cap, and written fill-only under the admin hold with an NSE source row, both or neither.
 * BSE's detail API prints no market maker figure, so a BSE-only SME issue is not a candidate here.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { canonicalNseSeries } from '../utils/nse-series.js';
import { gateNewFields } from '@ipodhan/shared/write-path';
import { parseNseDetailFields } from '../scrapers/nse-detail-fields.js';
import { fetchNSEIPODetailPayload } from '../scrapers/nse-api-client.js';
import { FieldSourcesRepository, IPORepository } from '@ipodhan/shared';

export const MARKET_MAKER_READS_PER_CYCLE = 5;
const READ_MEMO_SECONDS = 24 * 60 * 60;
const FAILED_MEMO_SECONDS = 6 * 60 * 60;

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
  wasTriedRecently(ipoId: string): Promise<boolean>;
  /** `failed` (the read or the write threw) is memoised for a shorter period than `read`. */
  markTried(ipoId: string, kind?: 'read' | 'failed'): Promise<void>;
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
  /** Most of this cycle's reads failed (site down, blocked): the step fails. One dead reply does not. */
  systemicFailure: boolean;
}

export async function runMarketMakerFillJob(deps: MarketMakerFillDeps): Promise<MarketMakerFillSummary> {
  const parse = deps.parse ?? parseNseDetailFields;
  const s: MarketMakerFillSummary = { candidates: 0, read: 0, filledIds: [], notPrinted: [], refused: [], failed: [], systemicFailure: false };
  const all = await deps.loadCandidates();
  s.candidates = all.length;
  for (const c of all) {
    if (s.read >= MARKET_MAKER_READS_PER_CYCLE) break;
    const [symbol, rawSeries] = (c.nseIssueKeys.length === 1 ? c.nseIssueKeys[0] : '').split('|');
    const series = canonicalNseSeries(rawSeries);
    if (!symbol || series === null || !c.issueSize || !c.priceMax) continue;
    if (await deps.wasTriedRecently(c.id)) continue;
    s.read++;
    try {
      const reply = parse(await deps.fetchDetail(symbol, series), symbol, c.companyName, {
        series, storedOpenDate: c.openDate, storedCloseDate: c.closeDate,
      });
      await deps.markTried(c.id);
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
        context: { segment: 'SME', issueSizeInr: c.issueSize, priceMax: c.priceMax },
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
      // Without this memo the same failing newest rows take the whole cap every cycle.
      try { await deps.markTried(c.id, 'failed'); } catch { /* best effort; the per-cycle cap still bounds the cost */ }
    }
  }
  s.systemicFailure = s.read >= 3 && s.failed.length * 2 >= s.read;
  if (s.read > 0 || s.failed.length > 0) deps.logger.info({ ...s }, 'Market maker shares fill');
  return s;
}

/** SME IPOs with no stored portion and an NSE key, newest open date first. Hidden rows are left alone. */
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
      isNull(schema.ipoDetails.marketMakerShares),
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
 * would write nothing there. Fill-only comes from the candidate query (column empty).
 */
export function makeMarketMakerFillDeps(db: any, redis: any, logger: MarketMakerFillDeps['logger']): MarketMakerFillDeps {
  const fieldSources = new FieldSourcesRepository(db, redis);
  const tried = (id: string) => `market-maker-fill:tried:${id}`;
  return {
    loadCandidates: () => loadMarketMakerCandidates(db),
    wasTriedRecently: async (id) => (await redis.get(tried(id))) !== null,
    markTried: async (id, kind) => { await redis.set(tried(id), '1', 'EX', kind === 'failed' ? FAILED_MEMO_SECONDS : READ_MEMO_SECONDS); },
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
