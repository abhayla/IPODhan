/**
 * OD-184 / OD-187, live path: bring the stored price band of every CLOSED IPO, and every IPO listed under
 * 30 days ago (flag `ENABLE_LISTED_RECORRECT`), in line with the band Chittorgarh's own detail page states
 * for the row's page id. The daily closed-row reconcile calls this pass;
 * `scripts/repair-price-band-from-chittorgarh-detail.ts` keeps its one-time path over the same decision
 * (`price-band-chittorgarh-catch-up.ts`).
 *
 * Only candidate rows have their page read (an end blank, floor = cap on a book-built issue, or the list's
 * final price differs from the cap), at most `MAX_PAGE_READS` a run, so a night reads a few dozen pages.
 * Who owns the stored value decides: a blank is filled, Chittorgarh's own figure is replaced, an exchange,
 * document, admin, other-source or untracked value is kept. The daily pass may correct again each run
 * (owner, 2026-12-13); the one-time tool freezes after one correction.
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type * as schema from '@ipodhan/shared/db/schema';
import { FieldSourcesRepository, IPORepository } from '@ipodhan/shared';
import { HeldByAdminError } from '@ipodhan/shared/services/field-hold';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import logger from '../utils/logger.js';
import type { PageJudge } from './page-link-gate.js';
import { chittorgarhPageIdOf } from './issue-size-report82-catch-up.js';
import { LISTED_RECORRECT_DAYS } from './issue-size-report82-pass.js';
import { requireSkipSlugs } from './unsafe-link-slugs.js';
import {
  PRICE_BAND_CATCH_UP_TOOL, collectListPriceByPageId, decidePriceBandCatchUp, extractPriceBandFromDetailHtml, isPriceBandCandidate, priceBandNeedRank,
  type ExchangeAnswer, type PageBand, type PriceBandInput, type PriceDecision,
} from './price-band-chittorgarh-catch-up.js';
import { readExchangeBand, type ExchangeBand } from './exchange-band-reader.js';
import { BASE_SOURCE_CONFIDENCE } from '../config/source-confidence.js';
import { webClaim, exchangeSiteUrl } from './write-source-claims.js';

type Db = NodePgDatabase<typeof schema>;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
const NO_CACHE = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async (): Promise<string[]> => [] } as never;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
/** The detail page is Chittorgarh's own statement; the same trust as its list. */
const DETAIL_CONFIDENCE = 60;
export const MAX_PAGE_READS = 60;
/** After this many page reads fail in a row the pass stops reading: the source is refusing or down. */
export const MAX_CONSECUTIVE_FETCH_FAILURES = 3;
/** OD-218: exchange re-reads a run (one per owning exchange per row); past it the end stays KEEP_EXCHANGE. */
export const MAX_EXCHANGE_READS = 20;
const PAGE_READ_GAP_MS = 1500;
const isWrite = (d: PriceDecision) => d.verdict === 'WRITE' || d.verdict === 'FILL';

export interface PriceBandPassRow {
  id: string; slug: string; status: string; priceRangeMin: number | null; priceRangeMax: number | null; faceValue: number | null;
  issueType: string | null; verifierUrl: string | null;
  companyName: string; openDate: unknown; closeDate: unknown; bseIpoNo: number | null;
  minSource: string | null; minLineage: unknown; minWitnesses: unknown; maxSource: string | null; maxLineage: unknown; maxWitnesses: unknown;
  minProtected: boolean; maxProtected: boolean;
  [lockFact: string]: unknown;
}
export interface PriceBandPassDeps {
  db: Db;
  redis: Redis | null;
  records: ReadonlyArray<Record<string, unknown>>;
  apply: boolean;
  today: string;
  caller: string;
  includeListed: boolean;
  /** E1674: rows whose stored link failed the link check are not read or written. Required: a missing set throws. */
  skipSlugs: ReadonlySet<string>;
  /** Reads one Chittorgarh detail page (url -> html). Injected so tests need no network. */
  fetchDetailHtml: (url: string) => Promise<string>;
  /** The page judge (OD-252): a page it refuses gives nothing. */
  pageIsOwn: PageJudge;
  /** OD-218: the owning exchange's own current statement of the band; without it an exchange-owned end is kept. */
  readExchange?: (row: PriceBandPassRow, exchange: 'NSE' | 'BSE') => Promise<ExchangeBand>;
  /** Pause between page reads; tests pass 0. */
  pageGapMs?: number;
  onDecision?: (row: PriceBandPassRow, d: PriceDecision) => void;
  onError?: (row: PriceBandPassRow, error: unknown) => void;
}
export interface PriceBandPassResult {
  rows: number; counts: Record<string, number>; pagesRead: number; written: number; writtenSlugs: string[];
  changedSinceRead: number; failed: number; failedSlugs: string[]; readCapReached: boolean; unreadCandidates: number;
  fetchFailed: number; fetchFailedSlugs: string[]; fetchAborted: boolean; exchangeReads: number;
}

const provenanceJoin = (alias: string, field: string) => sql.raw(
  `LEFT JOIN field_sources ${alias} ON ${alias}.ipo_id = i.id AND ${alias}.table_name = 'ipos' AND ${alias}.field_name = '${field}' AND ${alias}.row_key = ''`
);
const protectedExpr = (field: string) => sql.raw(
  `EXISTS (SELECT 1 FROM field_protection_metadata p WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = '${field}' AND p.is_protected)`
);
const selectRow = () => sql`
  SELECT i.id::text AS id, i.slug, i.status::text AS status, i.price_range_min AS "priceRangeMin", i.price_range_max AS "priceRangeMax",
         i.face_value AS "faceValue", i.verifier_url AS "verifierUrl",
         i.company_name AS "companyName", i.open_date AS "openDate", i.close_date AS "closeDate", i.bse_ipo_no AS "bseIpoNo",
         (SELECT d.issue_type::text FROM ipo_details d WHERE d.ipo_id = i.id LIMIT 1) AS "issueType",
         lo.source::text AS "minSource", lo.data_lineage AS "minLineage", lo.witnesses AS "minWitnesses",
         hi.source::text AS "maxSource", hi.data_lineage AS "maxLineage", hi.witnesses AS "maxWitnesses",
         ${scraperWriteBlockSqlColumns()},
         ${protectedExpr('priceRangeMin')} AS "minProtected", ${protectedExpr('priceRangeMax')} AS "maxProtected"
    FROM ipos i
    ${provenanceJoin('lo', 'priceRangeMin')}
    ${provenanceJoin('hi', 'priceRangeMax')}
   WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL`;

async function loadRows(db: Db, today: string, includeListed: boolean): Promise<PriceBandPassRow[]> {
  return rowsOf<PriceBandPassRow>(await db.execute(sql`${selectRow()}
    AND (i.status = 'CLOSED' OR (${includeListed}::boolean AND i.status = 'LISTED' AND i.listing_date >= (${today}::date - ${LISTED_RECORRECT_DAYS}::int)))
    ORDER BY i.slug`));
}

export type ExchangeReads = Partial<Record<'NSE' | 'BSE', ExchangeBand>>;
/** What each owning exchange now states for one end; undefined until the exchange was asked. */
export const answerFor = (reads: ExchangeReads | undefined, source: string | null, end: 'min' | 'max'): ExchangeAnswer | undefined => {
  if (!reads || (source !== 'NSE' && source !== 'BSE')) return undefined;
  const r = reads[source];
  if (!r) return undefined;
  return r.status === 'read' ? { status: 'read', exchange: r.exchange, value: end === 'min' ? r.min : r.max } : r;
};

export function inputOf(row: PriceBandPassRow, listPrice: number | null, duplicatePageId: boolean, page: PriceBandInput['page'], reads?: ExchangeReads): PriceBandInput {
  const locked = scraperWriteBlockedRaw(row as never).blocked;
  return {
    hasPageId: !!chittorgarhPageIdOf(row.verifierUrl), duplicatePageId, issueType: row.issueType, listPrice, faceValue: num(row.faceValue),
    min: { stored: num(row.priceRangeMin), source: row.minSource, lineage: row.minLineage, held: locked || row.minProtected, witnesses: row.minWitnesses, exchange: answerFor(reads, row.minSource, 'min') },
    max: { stored: num(row.priceRangeMax), source: row.maxSource, lineage: row.maxLineage, held: locked || row.maxProtected, witnesses: row.maxWitnesses, exchange: answerFor(reads, row.maxSource, 'max') },
    page, recorrect: true,
  };
}

/** D48: the exchange that owns every written field, else the Chittorgarh page the band was read from. */
export function priceBandClaim(writes: ReadonlyArray<{ writeSource?: 'NSE' | 'BSE' }>, pageUrl: string | null, readAt: string) {
  const owners = new Set(writes.map((w) => w.writeSource ?? null));
  const owner = owners.size === 1 ? [...owners][0] : null;
  return owner ? webClaim(owner, exchangeSiteUrl(owner), readAt) : webClaim('CHITTORGARH', pageUrl, readAt);
}

export function priceBandWriteOptions(caller: string, writes: ReadonlyArray<{ writeSource?: 'NSE' | 'BSE' }>, pageUrl: string | null, readAt: string) {
  return { honourProtection: { source: caller }, door: 'ipo-repository.update:fill' as const, claim: priceBandClaim(writes, pageUrl, readAt) };
}

async function applyRow(deps: PriceBandPassDeps, row: PriceBandPassRow, planned: PriceDecision[], listPrice: number | null, page: PageBand, pageId: string, readAt: string, reads?: ExchangeReads): Promise<boolean> {
  const changed = await deps.db.transaction(async (tx) => {
    if (!rowsOf(await tx.execute(sql`SELECT id FROM ipos WHERE id = ${row.id} FOR UPDATE`))[0]) return false;
    await tx.execute(sql`SELECT id FROM field_sources WHERE ipo_id = ${row.id} AND table_name = 'ipos' AND field_name IN ('priceRangeMin', 'priceRangeMax') AND row_key = '' FOR UPDATE`);
    const cur = rowsOf<PriceBandPassRow>(await tx.execute(sql`${selectRow()} AND i.id = ${row.id}`))[0];
    if (!cur || chittorgarhPageIdOf(cur.verifierUrl) !== pageId) return false;
    const again = decidePriceBandCatchUp(inputOf(cur, listPrice, false, page, reads));
    const writes = again.filter((d) => isWrite(d) && d.reference !== null);
    if (!again.every((d, i) => d.verdict === planned[i].verdict && d.reference === planned[i].reference) || writes.length === 0) return false;
    const patch: Record<string, number> = {};
    for (const w of writes) patch[w.field] = w.reference as number;
    const { dropped } = await new IPORepository(tx, NO_CACHE).updateReportingHolds(row.id, patch as never, priceBandWriteOptions(deps.caller, writes, cur.verifierUrl, readAt));
    if (dropped.length > 0) throw new HeldByAdminError(row.id, dropped);
    for (const w of writes) {
      const before = num(cur[w.field]);
      const replacedSource = w.field === 'priceRangeMin' ? cur.minSource : cur.maxSource;
      const exchange = w.writeSource;
      // app-clock-ok: readAt is a lineage note, not an ordering timestamp
      const lineage = exchange
        ? { tool: PRICE_BAND_CATCH_UP_TOOL, caller: deps.caller, od: 'OD-218', method: 'EXCHANGE_RECHECK', exchange, pageId, readAt, replacedSource, replacedValue: before, pageStates: page, exchangeStates: reads?.[exchange] ?? null } // app-clock-ok: readAt is a lineage note, not an ordering timestamp
        : { tool: PRICE_BAND_CATCH_UP_TOOL, caller: deps.caller, od: 'OD-187', method: 'CHITTORGARH_DETAIL_PAGE', pageId, readAt, replacedSource, pageStates: page, ...(w.restoresCollapsedBand ? { rule: 'OD-197' } : {}), ...(w.impossiblePair ? { rule: 'OD-225', replacedValue: before, listPrice } : {}) }; // app-clock-ok: readAt is a lineage note, not an ordering timestamp
      const stamped = await new FieldSourcesRepository(tx, NO_CACHE).trackFieldUpdate({
        ipoId: row.id, tableName: 'ipos', fieldName: w.field, source: exchange ?? 'CHITTORGARH', confidence: exchange ? BASE_SOURCE_CONFIDENCE[exchange] : DETAIL_CONFIDENCE,
        previousValue: before === null ? null : String(before), incomingValue: String(w.reference), dataLineage: lineage, updatedBy: deps.caller,
      });
      if (!stamped) throw new Error(`provenance row of ${row.slug} ${w.field} was not written; nothing written`);
    }
    return true;
  }).catch((e) => {
    if (e instanceof HeldByAdminError) return false;
    throw e;
  });
  if (changed && deps.redis) {
    await new IPORepository(deps.db, deps.redis).invalidateIpoCache(row.id, row.slug).catch((e) =>
      logger.warn({ slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e) }, 'Price band pass: cache invalidation failed (non-fatal)')
    );
  }
  return changed;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** OD-218: ask each exchange that owns a disputed end, within the per-run cap; an unasked exchange answers `unavailable`. */
async function askOwningExchanges(
  deps: PriceBandPassDeps, row: PriceBandPassRow, decisions: PriceDecision[], out: PriceBandPassResult, failures: { n: number }
): Promise<ExchangeReads> {
  const owners = new Set<'NSE' | 'BSE'>();
  for (const d of decisions) {
    if (d.verdict !== 'EXCHANGE_RECHECK') continue;
    const src = d.field === 'priceRangeMin' ? row.minSource : row.maxSource;
    if (src === 'NSE' || src === 'BSE') owners.add(src);
  }
  const reads: ExchangeReads = {};
  for (const exchange of owners) {
    if (!deps.readExchange) { reads[exchange] = { status: 'unavailable', cause: 'no exchange reader wired' }; continue; }
    if (out.exchangeReads >= MAX_EXCHANGE_READS) { reads[exchange] = { status: 'unavailable', cause: 'exchange read cap reached this run' }; continue; }
    if (failures.n >= MAX_CONSECUTIVE_FETCH_FAILURES) { reads[exchange] = { status: 'unavailable', cause: 'exchange reads stopped after repeated failures' }; continue; }
    const r = await deps.readExchange(row, exchange);
    // A row with nothing to ask (no key) made no request: it neither spends the read cap nor counts as a failed read.
    if (!(r.status === 'unavailable' && r.noKey)) {
      out.exchangeReads++;
      failures.n = r.status === 'unavailable' && !r.answered ? failures.n + 1 : 0;
    }
    reads[exchange] = r;
  }
  return reads;
}

/** The whole pass: decide every in-window row (reading the pages of candidates), then (when `apply`) write. */
export async function runPriceBandPass(deps: PriceBandPassDeps): Promise<PriceBandPassResult> {
  const skipSlugs = requireSkipSlugs(deps.skipSlugs, 'price band pass');
  const prices = collectListPriceByPageId(deps.records, (href) => chittorgarhPageIdOf(href ?? null));
  if (prices.size === 0) throw new Error('report 82 gave no usable row; refusing to judge any IPO against an empty list');
  const pageIdCount = new Map<string, number>();
  for (const r of rowsOf<{ verifierUrl: string | null }>(await deps.db.execute(sql`SELECT verifier_url AS "verifierUrl" FROM ipos WHERE verifier_url IS NOT NULL`))) {
    const id = chittorgarhPageIdOf(r.verifierUrl);
    if (id) pageIdCount.set(id, (pageIdCount.get(id) ?? 0) + 1);
  }
  const rows = await loadRows(deps.db, deps.today, deps.includeListed);
  // app-clock-ok: a lineage note of when the list was read, never ordered against a database time
  const readAt = new Date().toISOString();
  const out: PriceBandPassResult = {
    rows: rows.length, counts: {}, pagesRead: 0, written: 0, writtenSlugs: [], changedSinceRead: 0, failed: 0, failedSlugs: [],
    readCapReached: false, unreadCandidates: 0, fetchFailed: 0, fetchFailedSlugs: [], fetchAborted: false, exchangeReads: 0,
  };
  // Most urgent first (blank, then collapsed, then list mismatch); inside a tier the start moves by one row a day,
  // so a read cap cannot pin the same slice of rows every night.
  const dayNumber = Math.floor(Date.parse(`${deps.today}T00:00:00Z`) / 86_400_000);
  const rankOf = (r: PriceBandPassRow) => priceBandNeedRank(inputOf(r, null, false, undefined));
  const tiers = new Map<number, PriceBandPassRow[]>();
  for (const r of rows) {
    const list = tiers.get(rankOf(r)) ?? [];
    list.push(r);
    tiers.set(rankOf(r), list);
  }
  const ordered = [...tiers.keys()].sort((a, b) => a - b).flatMap((k) => {
    const list = tiers.get(k) as PriceBandPassRow[];
    const shift = list.length > 0 ? dayNumber % list.length : 0;
    return [...list.slice(shift), ...list.slice(0, shift)];
  });
  let consecutiveFailures = 0;
  const consecutiveExchangeFailures = { n: 0 };
  for (const row of ordered) {
    if (skipSlugs.has(row.slug)) { out.counts.SKIPPED_UNSAFE_LINK = (out.counts.SKIPPED_UNSAFE_LINK ?? 0) + 1; continue; }
    const pageId = chittorgarhPageIdOf(row.verifierUrl);
    const listPrice = pageId ? prices.get(pageId) ?? null : null;
    const duplicate = !!pageId && (pageIdCount.get(pageId) ?? 0) > 1;
    let page: PriceBandInput['page'];
    if (pageId && !duplicate && isPriceBandCandidate(inputOf(row, listPrice, duplicate, undefined))) {
      if (out.pagesRead >= MAX_PAGE_READS) { out.readCapReached = true; out.unreadCandidates++; continue; }
      if (out.fetchAborted) { out.unreadCandidates++; continue; }
      if (out.pagesRead > 0) await sleep(deps.pageGapMs ?? PAGE_READ_GAP_MS);
      out.pagesRead++;
      try {
        const html = await deps.fetchDetailHtml(String(row.verifierUrl));
        consecutiveFailures = 0;
        if (!(await deps.pageIsOwn(row.id, String(row.verifierUrl), html))) {
          out.counts.PAGE_NOT_OWN = (out.counts.PAGE_NOT_OWN ?? 0) + 1;
          continue;
        }
        page = extractPriceBandFromDetailHtml(html);
      } catch (e) {
        consecutiveFailures++;
        out.fetchFailed++;
        out.fetchFailedSlugs.push(row.slug);
        if (consecutiveFailures >= MAX_CONSECUTIVE_FETCH_FAILURES) out.fetchAborted = true;
        logger.warn({ slug: row.slug, ipoId: row.id, pageId, source: 'CHITTORGARH', error: e instanceof Error ? e.message : String(e) }, 'Price band pass: detail page read failed');
        page = 'FETCH_FAILED';
      }
    }
    let decisions = decidePriceBandCatchUp(inputOf(row, listPrice, duplicate, page));
    let reads: ExchangeReads | undefined;
    if (decisions.some((d) => d.verdict === 'EXCHANGE_RECHECK')) {
      reads = await askOwningExchanges(deps, row, decisions, out, consecutiveExchangeFailures);
      decisions = decidePriceBandCatchUp(inputOf(row, listPrice, duplicate, page, reads));
    }
    for (const d of decisions) {
      out.counts[d.verdict] = (out.counts[d.verdict] ?? 0) + 1;
      deps.onDecision?.(row, d);
    }
    const writes = decisions.filter(isWrite);
    if (writes.length === 0 || !pageId || !page || page === 'FETCH_FAILED' || !deps.apply) continue;
    try {
      if (await applyRow(deps, row, decisions, listPrice, page, pageId, readAt, reads)) { out.written++; out.writtenSlugs.push(row.slug); } else out.changedSinceRead++;
    } catch (e) {
      out.failed++;
      out.failedSlugs.push(row.slug);
      deps.onError?.(row, e);
    }
  }
  return out;
}
