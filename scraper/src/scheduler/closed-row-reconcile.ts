/**
 * OD-187: the daily reconcile of stored rows against Chittorgarh's IPO list, for EVERY status.
 *
 * The list scraper reads the list for UPCOMING and OPEN IPOs only, so anything the list says after an
 * issue closes never reached the row: the page link, the final issue size, the final dates. Each of
 * those was repaired once by a hand-started tool on 2026-12-13; this step runs the same decision
 * functions every day, so a new IPO needs no tool run.
 *
 * Steps are added here one at a time, each behind its own verdict. Order matters: the page link is
 * the identity every later step keys on, so it runs first.
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '@ipodhan/shared/db/schema';
import type { Redis } from 'ioredis';
import { runPageLinkPass, type PageLinkPassResult } from '../services/chittorgarh-page-link.js';
import { runIssueSizePass, type IssueSizePassResult } from '../services/issue-size-report82-pass.js';
import { runPriceBandPass, type PriceBandPassResult } from '../services/price-band-pass.js';
import { runTimetableDatesPass, trackedProvenanceWriter, type DatesPassResult } from '../services/timetable-dates-pass.js';

/** Written to `ipo_source_keys.bound_by`, so a daily link and a hand-run link can be told apart. */
export const CLOSED_ROW_RECONCILE_JOB = 'closed-row-reconcile';
const IST_OFFSET_MS = 330 * 60_000;

export interface ClosedRowReconcileDeps {
  db: NodePgDatabase<typeof schema>;
  redis: Redis | null;
  /** One read of report 82 (the caller's row floor has already refused a short read). */
  fetchReport: () => Promise<ReadonlyArray<Record<string, unknown>>>;
  /** Fewer rows than this is a short read, not a quiet year: nothing is judged against it. */
  minReportRows: number;
  /** Today in IST, yyyy-mm-dd (tests pin it; the job reads the clock). */
  today?: string;
  /** Flag `ENABLE_LISTED_RECORRECT`: value fields of IPOs listed under 30 days ago are corrected too. */
  recorrectListed?: boolean;
  /** Reads one Chittorgarh detail page (url -> html), for the price band step. */
  fetchDetailHtml: (url: string) => Promise<string>;
  /** Pause between detail page reads (tests pass 0). */
  pageGapMs?: number;
  logger: { info: (obj: object, msg: string) => void; warn: (obj: object, msg: string) => void; error: (obj: object, msg: string) => void };
}

export interface ClosedRowReconcileResult {
  success: boolean;
  errors: string[];
  pageLink?: Pick<PageLinkPassResult, 'counts' | 'linked' | 'linkedSlugs' | 'changedSinceRead' | 'failed' | 'failedSlugs'>;
  dates?: Pick<DatesPassResult, 'counts' | 'written' | 'writtenSlugs' | 'changedSinceRead' | 'failed' | 'failedSlugs'>;
  issueSize?: Omit<IssueSizePassResult, 'rows'>;
  priceBand?: Omit<PriceBandPassResult, 'rows'>;
}

export async function runClosedRowReconcile(deps: ClosedRowReconcileDeps): Promise<ClosedRowReconcileResult> {
  const records = await deps.fetchReport();
  if (records.length < deps.minReportRows) {
    return { success: false, errors: [`closed-row reconcile: report 82 returned ${records.length} rows (floor ${deps.minReportRows}); nothing judged against a short list`] };
  }
  const errors: string[] = [];
  const link = await runPageLinkPass({
    db: deps.db,
    redis: deps.redis,
    records,
    apply: true,
    boundBy: CLOSED_ROW_RECONCILE_JOB,
    onError: (d, e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      deps.logger.error(
        { slug: d.row.slug, ipoId: d.row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code },
        'Closed-row reconcile: page link write failed'
      );
    },
  });
  const pageLink = { counts: link.counts, linked: link.linked, linkedSlugs: link.linkedSlugs, changedSinceRead: link.changedSinceRead, failed: link.failed, failedSlugs: link.failedSlugs };
  deps.logger.info({ reportRows: records.length, pages: link.pages, ...pageLink }, 'Closed-row reconcile: page link pass complete');
  if (link.failed > 0) errors.push(`closed-row reconcile: page link write failed for ${link.failedSlugs.join(', ')}`);

  // Step 2 (OD-183, OD-188): open, close and listing date of CLOSED and LISTED rows, keyed on the page
  // link step 1 just wrote. A retired website's date may be replaced (owner, 2026-12-13 14:06 IST).
  const review: string[] = [];
  const dated = await runTimetableDatesPass({
    db: deps.db,
    redis: deps.redis,
    records,
    apply: true,
    // app-clock-ok: an IST calendar day for a plausibility check, never ordered against a database time
    today: deps.today ?? new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10),
    replaceRetiredWebsite: true,
    recorrect: { listed: deps.recorrectListed === true },
    caller: CLOSED_ROW_RECONCILE_JOB,
    writeProvenance: trackedProvenanceWriter(CLOSED_ROW_RECONCILE_JOB),
    onDecision: (row, d) => {
      if (d.verdict.startsWith('REVIEW_') || d.verdict === 'KEEP_UNTRACKED' || d.verdict === 'REFERENCE_AMBIGUOUS' || d.verdict === 'DUPLICATE_PAGE_ID') {
        review.push(`${row.slug}:${d.field}:${d.verdict}`);
      }
    },
    onError: (row, e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      deps.logger.error(
        { slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code },
        'Closed-row reconcile: date write failed'
      );
    },
  });
  const dates = { counts: dated.counts, written: dated.written, writtenSlugs: dated.writtenSlugs, changedSinceRead: dated.changedSinceRead, failed: dated.failed, failedSlugs: dated.failedSlugs };
  deps.logger.info({ reportRows: records.length, rows: dated.rows, ...dates, review }, 'Closed-row reconcile: dates pass complete');
  if (dated.failed > 0) errors.push(`closed-row reconcile: date write failed for ${dated.failedSlugs.join(', ')}`);

  // Step 3 (OD-181, OD-187): issue size of CLOSED rows (and listed under 30 days when the flag is on), after
  // the dates step. Only a Chittorgarh figure or a T-452 repair value is replaced.
  const sized = await runIssueSizePass({
    db: deps.db,
    redis: deps.redis,
    records,
    apply: true,
    // app-clock-ok: an IST calendar day for a window test, never ordered against a database time
    today: deps.today ?? new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10),
    caller: CLOSED_ROW_RECONCILE_JOB,
    includeListed: deps.recorrectListed === true,
    onDecision: (row, d, reference) => {
      if (d.verdict.startsWith('REVIEW_') || d.verdict === 'KEEP_UNTRACKED' || d.verdict === 'REFERENCE_AMBIGUOUS' || d.verdict === 'DUPLICATE_PAGE_ID') {
        review.push(`${row.slug}:issueSize:${d.verdict}:${String(reference)}`);
      }
    },
    onError: (row, e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      deps.logger.error(
        { slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code },
        'Closed-row reconcile: issue size write failed'
      );
    },
  });
  const { rows: sizedRows, ...issueSize } = sized;
  deps.logger.info({ rows: sizedRows, ...issueSize, review }, 'Closed-row reconcile: issue size pass complete');
  if (sized.failed > 0) errors.push(`closed-row reconcile: issue size write failed for ${sized.failedSlugs.join(', ')}`);

  // Step 4 (OD-184, OD-187): price band of CLOSED rows (and listed under 30 days when the flag is on), read from
  // the detail page of rows whose band looks unfinished. After the page link, which it keys on.
  const banded = await runPriceBandPass({
    db: deps.db,
    redis: deps.redis,
    records,
    apply: true,
    // app-clock-ok: an IST calendar day for a window test, never ordered against a database time
    today: deps.today ?? new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10),
    caller: CLOSED_ROW_RECONCILE_JOB,
    includeListed: deps.recorrectListed === true,
    fetchDetailHtml: deps.fetchDetailHtml,
    pageGapMs: deps.pageGapMs,
    onDecision: (row, d) => {
      if (d.verdict.startsWith('REVIEW_') || d.verdict === 'KEEP_UNTRACKED' || d.verdict === 'DUPLICATE_PAGE_ID') {
        review.push(`${row.slug}:${d.field}:${d.verdict}:${String(d.reference)}`);
      }
    },
    onError: (row, e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      deps.logger.error(
        { slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code },
        'Closed-row reconcile: price band write failed'
      );
    },
  });
  const { rows: bandedRows, ...priceBand } = banded;
  deps.logger.info({ rows: bandedRows, ...priceBand, review }, 'Closed-row reconcile: price band pass complete');
  if (banded.failed > 0) errors.push(`closed-row reconcile: price band write failed for ${banded.failedSlugs.join(', ')}`);
  // A page source that refused or failed is a result, not a quiet night: the run is reported failed so it retries.
  if (banded.fetchAborted) errors.push(`closed-row reconcile: price band pass stopped after ${banded.fetchFailed} failed page reads (${banded.fetchFailedSlugs.join(', ')}); ${banded.unreadCandidates} candidates unread`);
  if (banded.readCapReached) deps.logger.warn({ unreadCandidates: banded.unreadCandidates }, 'Closed-row reconcile: price band read cap reached; the rest are read on the next runs');
  return { success: errors.length === 0, errors, pageLink, dates, issueSize, priceBand };
}
