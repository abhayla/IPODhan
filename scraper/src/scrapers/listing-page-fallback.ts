/**
 * E-listed-no-price: price an IPO that report 25 does not carry from its own Chittorgarh page.
 * Pure selection plus a read loop with an injected fetcher; the decision itself is made by
 * planListingPerformanceUpdates, so every guard of the report-25 route applies unchanged.
 */
import type { StuckIpo } from '../services/listing-reconciliation.js';
import { planListingPerformanceUpdates, type PlannedRecord, type StoredListingPrice } from './listing-performance-plan.js';
import { pageMissing } from '../services/chittorgarh-page-reader.js';
import { listingRowFromPage, pageNameMatchesIpo, parseListingDayTrading } from './chittorgarh-listing-page.js';
import logger from '../utils/logger.js';

export const MAX_LISTING_PAGE_READS = 10;
export const MAX_CONSECUTIVE_PAGE_FAILURES = 3;
const PAGE_GAP_MS = 1500;

export type PageSkipReason =
  | 'no-page-link'
  | 'page-fetch-failed'
  | 'page-name-mismatch'
  | 'page-no-trading-block'
  | 'page-no-listing-date';

export interface PageCandidate extends StuckIpo {
  verifierUrl: string | null;
  /** ipos.listing_price_historical, the old column the floor also counts as a price. */
  listingPriceHistorical: number | string | null;
}

const positive = (v: number | string | null | undefined): boolean => Number(v) > 0;

/** Report 25 had no row for these IPOs, and the plan said so (not a guard refusal). */
export const REPORT_GAP_REASONS = ['no-listing-source-match', 'listing-date-mismatch'] as const;

/**
 * Only an IPO with NO listing_performance row and no historical price above 0 is read, so this route can
 * only INSERT: a stored row (even one with no price) keeps its current-price columns and its data_source.
 * Stored rows with no price above 0 are named by `storedRowsWithoutPrice` instead (design E-listed-no-price,
 * revision 1 B1(b)). Newest listing first, then id, so a capped run is stable.
 */
export function selectPageCandidates(
  skippedIds: ReadonlySet<string>,
  ipos: ReadonlyArray<PageCandidate>,
  stored: ReadonlyMap<string, StoredListingPrice>
): PageCandidate[] {
  return ipos
    .filter((i) => skippedIds.has(i.id) && !stored.has(i.id) && !positive(i.listingPriceHistorical))
    .sort((a, b) => String(b.listingDate ?? '').localeCompare(String(a.listingDate ?? '')) || a.id.localeCompare(b.id));
}

/** Names of report-gap IPOs that have a listing_performance row with no price above 0: logged, never rewritten here. */
export function storedRowsWithoutPrice(
  skippedIds: ReadonlySet<string>,
  ipos: ReadonlyArray<PageCandidate>,
  stored: ReadonlyMap<string, StoredListingPrice>
): string[] {
  return ipos.filter((i) => skippedIds.has(i.id) && stored.has(i.id) && !positive(stored.get(i.id)?.listingPrice) && !positive(i.listingPriceHistorical)).map((i) => i.companyName);
}

export interface PageFallbackDeps {
  fetchDetailHtml: (url: string) => Promise<string>;
  /** OD-252: the stored-link judgement of the page just read. False = write nothing from it. */
  pageIsOwn: (ipoId: string, url: string, html: string) => Promise<boolean>;
  pageGapMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface PageFallbackResult {
  records: PlannedRecord[];
  pagesRead: number;
  /** Company names per reason, so a remaining blank names its cause (signal-ownership R1, R6). */
  skipped: Record<string, string[]>;
  unread: string[];
}

export async function runListingPageFallback(
  candidates: ReadonlyArray<PageCandidate>,
  stored: ReadonlyMap<string, StoredListingPrice>,
  deps: PageFallbackDeps
): Promise<PageFallbackResult> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const gap = deps.pageGapMs ?? PAGE_GAP_MS;
  const out: PageFallbackResult = { records: [], pagesRead: 0, skipped: {}, unread: [] };
  const note = (reason: string, name: string) => (out.skipped[reason] ??= []).push(name);
  let consecutiveFailures = 0;

  for (const ipo of candidates) {
    if (!ipo.verifierUrl) {
      note('no-page-link', ipo.companyName);
      continue;
    }
    if (out.pagesRead >= MAX_LISTING_PAGE_READS || consecutiveFailures >= MAX_CONSECUTIVE_PAGE_FAILURES) {
      out.unread.push(ipo.companyName);
      continue;
    }
    if (out.pagesRead > 0 && gap > 0) await sleep(gap);
    out.pagesRead++;
    let html: string;
    try {
      html = await deps.fetchDetailHtml(ipo.verifierUrl);
      consecutiveFailures = 0;
    } catch (error) {
      // A dead IPO link is the site answering, so it says nothing about the next page.
      if (!pageMissing(error)) consecutiveFailures++;
      note('page-fetch-failed', ipo.companyName);
      logger.warn({ ipoId: ipo.id, slug: ipo.slug, error: error instanceof Error ? error.message : String(error) }, 'Listing page read failed (continuing)');
      continue;
    }
    const page = parseListingDayTrading(html);
    if (!page || page.listingClose == null) {
      note('page-no-trading-block', ipo.companyName);
      continue;
    }
    if (!pageNameMatchesIpo(page.pageCompany, ipo.companyName)) {
      note('page-name-mismatch', ipo.companyName);
      continue;
    }
    let own: boolean;
    try {
      own = await deps.pageIsOwn(ipo.id, ipo.verifierUrl, html);
    } catch (error) {
      note('page-link-unchecked', ipo.companyName);
      logger.warn({ ipoId: ipo.id, slug: ipo.slug, error: error instanceof Error ? error.message : String(error) }, 'Listing page link could not be checked (nothing written)');
      continue;
    }
    if (!own) {
      note('page-link-unsafe', ipo.companyName);
      continue;
    }
    if (!page.listedOn || !ipo.listingDate) {
      note('page-no-listing-date', ipo.companyName);
      continue;
    }
    const row = listingRowFromPage(ipo.companyName, page);
    if (!row) continue;
    const plan = planListingPerformanceUpdates([ipo], [row], stored);
    out.records.push(...plan.records);
    for (const s of plan.skipped) note(s.reason, s.companyName);
  }
  return out;
}
