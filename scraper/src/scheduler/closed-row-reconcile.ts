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
import { createHash } from 'node:crypto';
import { runPageLinkPass, type PageLinkPassResult } from '../services/chittorgarh-page-link.js';
import { runIssueSizePass, type IssueSizePassResult } from '../services/issue-size-report82-pass.js';
import { UNTRACKED_REASON_PREFIX } from '../services/issue-size-report82-catch-up.js';
import { runLeadManagerFillPass, type LeadManagerFillResult } from '../services/lead-manager-report82-fill.js';
import { runDocumentLeadManagerCorrectionPass, type LeadManagerCorrectionResult } from '../services/document-lead-manager-correction.js';
import { runPriceBandPass, type PriceBandPassDeps, type PriceBandPassResult } from '../services/price-band-pass.js';
import { daysBetween } from '../services/timetable-dates-report82-catch-up.js';
import { runRegistrarFillPass, type RegistrarFillResult } from '../services/detail-registrar-fill.js';
import { LISTED_RECORRECT_DAYS } from '../services/issue-size-report82-pass.js';
import { reportPagesOf } from '../services/chittorgarh-page-link.js';
import { makePageJudge, type PageJudge } from '../services/page-link-gate.js';
import { countLinkVerdicts, UNSAFE_LINK_VERDICTS, unsafeLinkSlugs, unsafeVerdictCount } from '../services/unsafe-link-slugs.js';
import { runBseKeyPass, type BseKeyPassResult } from '../services/bse-ipo-no-link.js';
import type { BSEDetailRow } from '../scrapers/bse-api-scraper.js';
import { runDateSequenceHeal, type DateHealResult } from '../services/date-sequence-heal.js';
import { runTimetableDatesPass, trackedProvenanceWriter, type DatesPassResult } from '../services/timetable-dates-pass.js';

/** Written to `ipo_source_keys.bound_by`, so a daily link and a hand-run link can be told apart. */
export const CLOSED_ROW_RECONCILE_JOB = 'closed-row-reconcile';
/** scraper_steps.step of the reconcile's own ledger row: the DB home of "when did it last succeed" (the Redis stamp is only its cache). */
export const CLOSED_ROW_RECONCILE_LEDGER_STEP = 'closedRowReconcile';
/** How far back the reconcile reads report 82, across the year line: wider than the 400-day reference comparison. */
export const CLOSED_ROW_RECONCILE_LOOKBACK_DAYS = 420;
/** A failing reconcile retries on a 30-minute wake, at most this many tries an IST day, then it waits for tomorrow. */
export const CLOSED_ROW_RECONCILE_MAX_ATTEMPTS_PER_DAY = 8;
/** Minimum gap between two attempts: 3 h x 8 attempts covers the whole day, so an outage of up to 24 h still gets retries. */
export const CLOSED_ROW_RECONCILE_MIN_GAP_SECONDS = 3 * 3600;
const IST_OFFSET_MS = 330 * 60_000;
/** Page link verdicts that need a person; NO_NAME_MATCH, ENDED and KEEP_HELD are routine and only counted. */
const LINK_REVIEW_VERDICTS: ReadonlySet<string> = new Set(['OTHER_LINK', 'KEY_ON_ROW', 'SCORE_HELD', 'STORED_AMBIGUOUS', 'PAGE_TAKEN']);
/** First IST day the list window covers (reconcile lookback), as an ISO day. */
function windowStartIso(today: string): string {
  return new Date(Date.parse(`${today}T00:00:00Z`) - CLOSED_ROW_RECONCILE_LOOKBACK_DAYS * 86_400_000).toISOString().slice(0, 10);
}
/** Longest list of slugs put into one owner alert. */
const MAX_REVIEW_IN_ALERT = 25;
/**
 * E1674: the steps that read a value from a row's stored Chittorgarh page. Each gets the one unsafe-link set, and the
 * invariant below loops over this list: a step added later must be added here or it is neither skipped nor checked.
 */
export const LINK_GUARDED_PASSES = ['dates', 'issueSize', 'priceBand', 'registrar', 'leadManagers'] as const;
type LinkGuardedPass = (typeof LINK_GUARDED_PASSES)[number];
/** Owner, 2026-12-22: the blank lead manager fill touches only IPOs that closed in the last month. */
export const LEAD_MANAGER_FILL_WINDOW_DAYS = 30;

export interface ClosedRowReconcileDeps {
  /** Flag `ENABLE_CREATE_MISSING_ROWS`: when set, list pages with no stored row are created (new rows only, as CLOSED). */
  createMissingRows?: (pageIds: string[]) => Promise<{ iposProcessed?: number; iposInserted?: number; iposFailed?: number; errors?: string[] }>;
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
  /** Flag `ENABLE_DETAIL_LOT_FILL` (OD-201): the registrar step also fills a blank lot size from the same page read. */
  fillLotSize?: boolean;
  /** E-bse-ipo-no-gap: reads one BSE detail record by IPO_NO. Absent = the BSE key pass is not run (tests that do not cover it). */
  fetchBseDetail?: (ipoNo: number) => Promise<BSEDetailRow | null>;
  /** Pause between BSE detail reads (tests pass 0). */
  bseGapMs?: number;
  /** Reads one Chittorgarh detail page (url -> html), for the price band step. */
  fetchDetailHtml: (url: string) => Promise<string>;
  /** The page judge; absent = the live one, checked against this run's list. */
  pageIsOwn?: PageJudge;
  /** Pause between detail page reads (tests pass 0). */
  pageGapMs?: number;
  /** OD-218: the owning exchange's own current band statement; absent = an exchange-owned end the page disputes is kept. */
  readExchange?: PriceBandPassDeps['readExchange'];
  /** Announces the review list once per run (the Notifier in the scraper). Optional so tests need none. */
  notifyReview?: (title: string, body: string, dedupeKey: string) => void;
  logger: { info: (obj: object, msg: string) => void; warn: (obj: object, msg: string) => void; error: (obj: object, msg: string) => void };
}

export interface ClosedRowReconcileResult {
  success: boolean;
  errors: string[];
  pageLink?: Pick<PageLinkPassResult, 'counts' | 'linked' | 'linkedSlugs' | 'changedSinceRead' | 'failed' | 'failedSlugs'>;
  dates?: Pick<DatesPassResult, 'counts' | 'written' | 'writtenSlugs' | 'changedSinceRead' | 'failed' | 'failedSlugs'>;
  issueSize?: Omit<IssueSizePassResult, 'rows'>;
  priceBand?: Omit<PriceBandPassResult, 'rows'>;
  registrar?: Omit<RegistrarFillResult, 'rows'>;
  leadManagers?: LeadManagerFillResult;
  leadManagerCorrections?: LeadManagerCorrectionResult;
  dateHeal?: DateHealResult;
  bseKey?: Pick<BseKeyPassResult, 'counts' | 'linked' | 'linkedSlugs' | 'filledSlugs' | 'read' | 'readFailed' | 'fetchAborted' | 'failed' | 'failedSlugs' | 'refusedSlugs' | 'changedSinceRead' | 'numbersPlanned'>;
  /** Rows a person must look at, `slug:field:verdict`; the run is still a success, the list is the signal. */
  review?: string[];
  /** Page ids of closed list pages with no stored row (own alert, not part of `review`). */
  missingPages?: string[];
  /** The create-missing-rows run, when it ran (counts only; the rows are named in the scraper log). */
  createdMissing?: { iposProcessed?: number; iposInserted?: number; iposFailed?: number } | null;
}

/** BSE key verdicts a person must look at; NO_MATCH, NO_DATE and LINK are routine. */
const BSE_KEY_REVIEW_VERDICTS: ReadonlySet<string> = new Set(['TWIN', 'AMBIGUOUS', 'INCOMPLETE', 'TAKEN', 'DATE_DIFFERS', 'HAS_KEY', 'KEY_COLUMN_DIFFERS', 'NUMBER_DIFFERS']);

/**
 * E-bse-ipo-no-gap: runs before the report-82 read on purpose, so a short Chittorgarh list does not skip it. A BSE read
 * problem is a review item, never an error (an error would mark the reconcile failed and retry it up to 8 times a day);
 * only a failed WRITE is an error.
 */
async function runBseKeyStep(deps: ClosedRowReconcileDeps, today: string, review: string[], errors: string[]): Promise<ClosedRowReconcileResult['bseKey']> {
  if (!deps.fetchBseDetail) return undefined;
  try {
    const res = await runBseKeyPass({
      db: deps.db, today, apply: true, mode: 'live', boundBy: CLOSED_ROW_RECONCILE_JOB, fetchDetail: deps.fetchBseDetail, paceMs: deps.bseGapMs,
      onDecision: (d) => { if (BSE_KEY_REVIEW_VERDICTS.has(d.verdict)) review.push(`${d.row.slug}:bseKey:${d.verdict}`); },
    });
    for (const slug of res.refusedSlugs) review.push(`${slug}:bseKey:BIND_REFUSED`);
    if (res.fetchAborted || res.readFailed > 0) review.push(`bse:bseKey:READ_FAILED:${res.readFailed}of${res.read + res.readFailed}`);
    if (res.failed > 0) errors.push(`closed-row reconcile: BSE key write failed for ${res.failedSlugs.join(', ')}`);
    deps.logger.info({ counts: res.counts, linked: res.linked, linkedSlugs: res.linkedSlugs, filledSlugs: res.filledSlugs, incomplete: res.incomplete, read: res.read, readFailed: res.readFailed, planned: res.numbersPlanned, refused: res.refusedSlugs }, 'Closed-row reconcile: BSE key pass complete');
    for (const d of res.decisions.filter((x) => x.verdict === 'LINK' && res.linkedSlugs.includes(x.row.slug))) {
      deps.logger.info({ slug: d.row.slug, rowName: d.row.companyName, bseName: d.detail?.name, ipoNo: d.detail?.ipoNo, open: d.detail?.open, close: d.detail?.close }, 'Closed-row reconcile: BSE key bound');
    }
    return { counts: res.counts, linked: res.linked, linkedSlugs: res.linkedSlugs, filledSlugs: res.filledSlugs, read: res.read, readFailed: res.readFailed, fetchAborted: res.fetchAborted, failed: res.failed, failedSlugs: res.failedSlugs, refusedSlugs: res.refusedSlugs, changedSinceRead: res.changedSinceRead, numbersPlanned: res.numbersPlanned };
  } catch (e) {
    deps.logger.warn({ error: e instanceof Error ? e.message : String(e) }, 'Closed-row reconcile: BSE key pass failed (non-fatal)');
    review.push('bse:bseKey:PASS_FAILED');
    return undefined;
  }
}

export async function runClosedRowReconcile(deps: ClosedRowReconcileDeps): Promise<ClosedRowReconcileResult> {
  // app-clock-ok: an IST calendar day for a window test, never ordered against a database time
  const today = deps.today ?? new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
  const errors: string[] = [];
  // Every verdict a person must look at, by slug, from all steps; announced once at the end (signal-ownership R1, R4).
  const review: string[] = [];
  const bseKey = await runBseKeyStep(deps, today, review, errors);
  const records = await deps.fetchReport();
  if (records.length < deps.minReportRows) {
    return { success: false, errors: [`closed-row reconcile: report 82 returned ${records.length} rows (floor ${deps.minReportRows}); nothing judged against a short list`, ...errors], bseKey, review };
  }
  // R1: a row inside the list's window that no list name matches is named, not only counted (A10).
  const unmatchedInWindow: string[] = [];
  // Requirement 3.8: the run record shows the chosen (or held) page's score and the next one's.
  const linkScores: Array<{ slug: string; verdict: string; pageId: string; score: number; next: number | null }> = [];
  const link = await runPageLinkPass({
    today,
    db: deps.db,
    redis: deps.redis,
    records,
    apply: true,
    boundBy: CLOSED_ROW_RECONCILE_JOB,
    fetchDetailHtml: deps.fetchDetailHtml,
    onDecision: (d) => {
      if (d.page && d.score !== undefined && (d.verdict === 'LINK' || (d.row.openDate ?? '') >= windowStartIso(today))) {
        linkScores.push({ slug: d.row.slug, verdict: d.verdict, pageId: d.page.pageId, score: d.score, next: d.nextScore ?? null });
      }
      if (d.verdict === 'LINK' && d.via === 'OD-211') review.push(`${d.row.slug}:pageLink:LINK_OD211`);
      if (LINK_REVIEW_VERDICTS.has(d.verdict)) review.push(`${d.row.slug}:pageLink:${d.verdict}`);
      if (d.verdict === 'NO_NAME_MATCH' && d.row.openDate && d.row.openDate >= windowStartIso(today)) unmatchedInWindow.push(`${d.row.slug}:${d.row.openDate}`);
    },
    onError: (d, e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      deps.logger.error(
        { slug: d.row.slug, ipoId: d.row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code },
        'Closed-row reconcile: page link write failed'
      );
    },
  });
  if (unmatchedInWindow.length > 0) {
    deps.logger.warn({ unmatched: unmatchedInWindow }, 'Closed-row reconcile: stored rows inside the list window that no list name matches');
  }
  const pageLink = { counts: link.counts, linked: link.linked, linkedSlugs: link.linkedSlugs, changedSinceRead: link.changedSinceRead, failed: link.failed, failedSlugs: link.failedSlugs, linkScores };
  deps.logger.info({ reportRows: records.length, pages: link.pages, ...pageLink }, 'Closed-row reconcile: page link pass complete');
  // List pages with no stored row: named by page id and name, and a closed one is a review item until rows are created.
  const missingClosed = link.missing.filter((m) => m.verdict === 'MISSING_CLOSED');
  const missingIds = missingClosed.map((m) => `page-${m.page.pageId}`);
  if (link.missing.length > 0) {
    deps.logger.warn({ missing: link.missing.map((m) => `${m.page.pageId}:${m.page.name}:${m.verdict}`) }, 'Closed-row reconcile: list pages with no stored row');
  }
  // Rows that already carry a link are checked against the list too: a wrong or shared link is a review item, never rewritten here.
  const badLinks = link.linkedChecks.filter((c) => UNSAFE_LINK_VERDICTS.has(c.verdict));
  for (const c of badLinks) review.push(`${c.row.slug}:pageLink:${c.verdict}:page-${c.page?.pageId ?? c.namesakePageIds?.join('+') ?? '?'}`);
  if (badLinks.length > 0) {
    deps.logger.warn({ linked: badLinks.map((c) => `${c.row.slug}:${c.verdict}:${c.reason}`) }, 'Closed-row reconcile: stored page links that disagree with the list');
  }
  // E1674: every step below skips these rows. The count is taken without the set builder, so a builder that returns too few
  // (or nothing) is caught here and the run then skips EVERY linked row instead of trusting it (fail closed).
  const verdictCounts = countLinkVerdicts(link.linkedChecks);
  const unsafeExpected = unsafeVerdictCount(verdictCounts);
  const builtUnsafe = unsafeLinkSlugs(link.linkedChecks);
  const setSizeMismatch = builtUnsafe.size !== unsafeExpected;
  const unsafeSlugSet: ReadonlySet<string> = setSizeMismatch ? new Set(link.linkedChecks.map((c) => c.row.slug)) : builtUnsafe;
  const unsafeAlerts: string[] = [];
  if (setSizeMismatch) {
    unsafeAlerts.push(`UNSAFE_SET_SIZE_MISMATCH:built-${builtUnsafe.size}:counted-${unsafeExpected}`);
    errors.push(`closed-row reconcile: unsafe-link set has ${builtUnsafe.size} rows but the verdict counts give ${unsafeExpected}; every linked row is skipped this run`);
  }
  deps.logger.info({ verdictCounts, unsafeLinkSkipped: unsafeSlugSet.size, slugs: [...unsafeSlugSet].slice(0, MAX_REVIEW_IN_ALERT) }, 'Closed-row reconcile: stored page link verdicts');
  if (link.failed > 0) errors.push(`closed-row reconcile: page link write failed for ${link.failedSlugs.join(', ')}`);

  // Created BEFORE steps 2-4 on purpose: the new rows carry the name, status, issue size, page link and (OD-202) open and close date, and the
  // dates, issue size and price band steps read stored rows when they start, so a row created after them waits
  // a whole day for them (staging 14 Dec 2026: 36 new rows had no price band until the next run).
  // Root fix for the gap above: the Chittorgarh scraper already reads every list row, but its status gate dropped a
  // row the database had never seen unless it was UPCOMING or OPEN. This run lets it create only the new CLOSED ones.
  let created: { iposProcessed?: number; iposInserted?: number; iposFailed?: number } | null = null;
  if (missingClosed.length > 0 && deps.createMissingRows) {
    try {
      // Only the pages named above: the run cannot create a row the plan did not call missing.
      const r = await deps.createMissingRows(missingClosed.map((m) => m.page.pageId));
      created = { iposProcessed: r.iposProcessed, iposInserted: r.iposInserted, iposFailed: r.iposFailed };
      deps.logger.info({ missing: missingClosed.length, pageIds: missingClosed.map((m) => m.page.pageId), ...created }, 'Closed-row reconcile: create-missing-rows run complete');
      if ((r.iposInserted ?? 0) > missingClosed.length) errors.push(`closed-row reconcile: create-missing-rows inserted ${r.iposInserted} rows for ${missingClosed.length} missing pages`);
      if ((r.iposFailed ?? 0) > 0) {
        // A row that cannot be written is named for a person; it does not fail the run, or the whole reconcile would rerun every wake.
        deps.logger.error({ failed: r.iposFailed, errors: (r.errors ?? []).slice(0, 10) }, 'Closed-row reconcile: missing rows failed to write');
        review.push(`create-missing:failed:${r.iposFailed}`);
      }
    } catch (e) {
      errors.push(`closed-row reconcile: create-missing-rows run failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // Step 2 (OD-183, OD-188): open, close and listing date of CLOSED and LISTED rows, keyed on the page
  // link step 1 just wrote. A retired website's date may be replaced (owner, 2026-12-13 14:06 IST).
  const dated = await runTimetableDatesPass({
    db: deps.db,
    redis: deps.redis,
    records,
    apply: true,
    today,
    replaceRetiredWebsite: true,
    recorrect: { listed: deps.recorrectListed === true },
    // OD-203: a blank open or close date is filled from the list, except for a row whose link may not be its own page.
    skipSlugs: unsafeSlugSet,
    blankFill: { skipSlugs: unsafeSlugSet },
    caller: CLOSED_ROW_RECONCILE_JOB,
    writeProvenance: trackedProvenanceWriter(CLOSED_ROW_RECONCILE_JOB),
    onDecision: (row, d) => {
      // Old LISTED rows are outside every correction window: their standing verdicts are not tonight's news.
      const listing = row.dates.listingDate.stored;
      const inScope = row.status === 'CLOSED' || (deps.recorrectListed === true && !!listing && daysBetween(listing, today) <= LISTED_RECORRECT_DAYS);
      if (inScope && (d.verdict.startsWith('REVIEW_') || d.verdict === 'KEEP_UNTRACKED' || d.verdict === 'REFERENCE_AMBIGUOUS' || d.verdict === 'DUPLICATE_PAGE_ID')) {
        review.push(`${row.slug}:${d.field}:${d.verdict}`);
      }
      // OD-203: a blank the fill refused (admin-cleared, held, a credible source spoke) is named, never a quiet night.
      if (inScope && row.dates[d.field].stored === null && (d.verdict === 'KEEP_ADMIN' || d.verdict === 'KEEP_HELD' || d.verdict === 'KEEP_CREDIBLE_WITNESS')) {
        review.push(`${row.slug}:${d.field}:blank:${d.verdict}`);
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
  deps.logger.info({ reportRows: records.length, rows: dated.rows, ...dates }, 'Closed-row reconcile: dates pass complete');
  if (dated.failed > 0) errors.push(`closed-row reconcile: date write failed for ${dated.failedSlugs.join(', ')}`);

  // Step 3 (OD-181, OD-187): issue size of CLOSED rows (and listed under 30 days when the flag is on), after
  // the dates step. Only a Chittorgarh figure or a T-452 repair value is replaced.
  const sized = await runIssueSizePass({
    db: deps.db,
    redis: deps.redis,
    records,
    apply: true,
    today,
    caller: CLOSED_ROW_RECONCILE_JOB,
    includeListed: deps.recorrectListed === true,
    skipSlugs: unsafeSlugSet,
    onDecision: (row, d, reference) => {
      if (d.verdict.startsWith('REVIEW_') || d.verdict === 'KEEP_UNTRACKED' || d.verdict === 'REFERENCE_AMBIGUOUS' || d.verdict === 'DUPLICATE_PAGE_ID') {
        review.push(`${row.slug}:issueSize:${d.verdict}:${String(reference)}`);
      } else if (d.verdict === 'WRITE' && d.reason.startsWith(UNTRACKED_REASON_PREFIX)) {
        review.push(`${row.slug}:issueSize:WRITE_UNTRACKED:${String(reference)}`);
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
  deps.logger.info({ rows: sizedRows, ...issueSize }, 'Closed-row reconcile: issue size pass complete');
  if (sized.failed > 0) errors.push(`closed-row reconcile: issue size write failed for ${sized.failedSlugs.join(', ')}`);

  // Step 4 (OD-184, OD-187): price band of CLOSED rows (and listed under 30 days when the flag is on), read from
  // the detail page of rows whose band looks unfinished. After the page link, which it keys on.
  const pageIsOwn = deps.pageIsOwn ?? makePageJudge(deps.db as never, async () => reportPagesOf(records as never));
  const banded = await runPriceBandPass({
    db: deps.db,
    redis: deps.redis,
    records,
    apply: true,
    today,
    caller: CLOSED_ROW_RECONCILE_JOB,
    includeListed: deps.recorrectListed === true,
    skipSlugs: unsafeSlugSet,
    fetchDetailHtml: deps.fetchDetailHtml,
    pageIsOwn,
    readExchange: deps.readExchange,
    pageGapMs: deps.pageGapMs,
    onDecision: (row, d) => {
      if (d.verdict.startsWith('REVIEW_') || d.verdict === 'KEEP_UNTRACKED' || d.verdict === 'DUPLICATE_PAGE_ID') {
        review.push(`${row.slug}:${d.field}:${d.verdict}:${String(d.reference)}`);
      }
      // E-band-xchg-3: a stored NSE/BSE figure kept because a credible witness speaks to it was silent before.
      if (d.verdict === 'KEEP_CREDIBLE_WITNESS' && d.witness) {
        const minEnd = d.field === 'priceRangeMin';
        const source = minEnd ? row.minSource : row.maxSource;
        const stored = minEnd ? row.priceRangeMin : row.priceRangeMax;
        if ((source === 'NSE' || source === 'BSE') && stored !== null && stored !== undefined) {
          const kind = Number(d.witness.value) === Number(stored) ? 'EXCHANGE_END_WITNESS_CONFIRMS_STORED' : 'EXCHANGE_END_WITNESS_THIRD_FIGURE';
          review.push(`${row.slug}:${d.field}:${kind}:${String(d.reference)}:${d.witness.source}=${String(d.witness.value)}`);
        }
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
  deps.logger.info({ rows: bandedRows, ...priceBand }, 'Closed-row reconcile: price band pass complete');
  if (banded.failed > 0) errors.push(`closed-row reconcile: price band write failed for ${banded.failedSlugs.join(', ')}`);
  // A page source that refused or failed is a result, not a quiet night: the run is reported failed so it retries.
  if (banded.fetchAborted) errors.push(`closed-row reconcile: price band pass stopped after ${banded.fetchFailed} failed page reads (${banded.fetchFailedSlugs.join(', ')}); ${banded.unreadCandidates} candidates unread`);
  if (banded.readCapReached) deps.logger.warn({ unreadCandidates: banded.unreadCandidates }, 'Closed-row reconcile: price band read cap reached; the rest are read on the next runs');
  // Step 5 (A17, OD-187): a blank registrar of CLOSED and LISTED rows, filled from the row's own Chittorgarh detail
  // page. Fill only; a stored, held or locked registrar is kept. A failed page read is reported, never a quiet night.
  const registrarFill = await runRegistrarFillPass({
    db: deps.db,
    redis: deps.redis,
    apply: true,
    caller: CLOSED_ROW_RECONCILE_JOB,
    fetchDetailHtml: deps.fetchDetailHtml,
    pageIsOwn,
    pageGapMs: deps.pageGapMs,
    fillLotSize: deps.fillLotSize === true,
    skipSlugs: unsafeSlugSet,
    onDecision: (row, field, verdict) => {
      const reviewable = ['PAGE_NO_REGISTRAR', 'DUPLICATE_PAGE_ID', 'NO_PAGE_ID', 'KEEP_HELD', 'KEEP_OTHER_SOURCE', 'LOT_ECONOMICS_REFUSED'];
      if (reviewable.includes(verdict)) review.push(`${row.slug}:${field}:${verdict}`);
    },
    onError: (row, e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      deps.logger.error(
        { slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code },
        'Closed-row reconcile: registrar write failed'
      );
    },
  });
  const { rows: registrarRows, ...registrar } = registrarFill;
  deps.logger.info({ rows: registrarRows, ...registrar }, 'Closed-row reconcile: registrar pass complete');
  if (registrarFill.failed > 0) errors.push(`closed-row reconcile: registrar write failed for ${registrarFill.failedSlugs.join(', ')}`);
  if (registrarFill.fetchAborted) errors.push(`closed-row reconcile: registrar pass stopped after ${registrarFill.fetchFailed} failed page reads (${registrarFill.fetchFailedSlugs.join(', ')}); ${registrarFill.unreadCandidates} candidates unread`);
  if (registrarFill.readCapReached) deps.logger.warn({ unreadCandidates: registrarFill.unreadCandidates }, 'Closed-row reconcile: registrar read cap reached; the rest are read on the next runs');
  // Blank SME lead managers of issues closed inside the window, from the same report read (the list scrape that
  // carries this column runs for UPCOMING and OPEN only).
  const leadManagers = await runLeadManagerFillPass({
    db: deps.db,
    redis: deps.redis,
    records,
    apply: true,
    today,
    windowDays: LEAD_MANAGER_FILL_WINDOW_DAYS,
    caller: CLOSED_ROW_RECONCILE_JOB,
    skipSlugs: unsafeSlugSet,
    onError: (row, e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      deps.logger.error(
        { slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code },
        'Closed-row reconcile: lead manager write failed'
      );
    },
  });
  deps.logger.info({ ...leadManagers }, 'Closed-row reconcile: lead manager fill complete');
  if (leadManagers.failed > 0) errors.push(`closed-row reconcile: lead manager write failed for ${leadManagers.failedSlugs.join(', ')}`);
  // A stored website or exchange name the offer document prints in full is completed from the document's recorded read.
  const leadManagerCorrections = await runDocumentLeadManagerCorrectionPass({
    db: deps.db,
    redis: deps.redis,
    today,
    windowDays: LEAD_MANAGER_FILL_WINDOW_DAYS,
    caller: CLOSED_ROW_RECONCILE_JOB,
    onError: (slug, e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      deps.logger.error(
        { slug, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code },
        'Closed-row reconcile: lead manager correction failed'
      );
    },
  });
  deps.logger.info({ ...leadManagerCorrections }, 'Closed-row reconcile: lead manager correction complete');
  if (leadManagerCorrections.failed.length > 0) errors.push(`closed-row reconcile: lead manager correction failed for ${leadManagerCorrections.failed.join(', ')}`);
  // Step 6 (A12, OD-238): stored CLOSED and LISTED rows whose date sequence broke after the write (an exchange moved the
  // close date onto a retired writer's allotment date). The same rule as the write boundary; only the allotment date is
  // blanked, anything else is named. After the dates pass on purpose, so a close date moved tonight is judged tonight.
  const dateHeal = await runDateSequenceHeal({
    db: deps.db,
    redis: deps.redis,
    apply: true,
    caller: CLOSED_ROW_RECONCILE_JOB,
    onDecision: (row, d) => { if (d.verdict !== 'NULL_ALLOTMENT') review.push(`${row.slug}:dateSequence:${d.verdict}:${d.changed.join('+')}`); },
    onError: (row, e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      deps.logger.error(
        { slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code },
        'Closed-row reconcile: date sequence heal write failed'
      );
    },
  });
  deps.logger.info({ ...dateHeal }, 'Closed-row reconcile: date sequence heal complete');
  if (dateHeal.failed > 0) errors.push(`closed-row reconcile: date sequence heal failed for ${dateHeal.failedSlugs.join(', ')}`);
  // E1674 invariant: a step must never have written a row whose link failed the check. Sent on its own alert (the shared
  // review list shows only its first 25 items), and kept in errors as the second signal.
  const writtenBy: Record<LinkGuardedPass, readonly string[]> = {
    dates: dated.writtenSlugs, issueSize: sized.writtenSlugs, priceBand: banded.writtenSlugs, registrar: registrarFill.writtenSlugs, leadManagers: leadManagers.writtenSlugs,
  };
  for (const pass of LINK_GUARDED_PASSES) {
    for (const slug of writtenBy[pass].filter((w) => unsafeSlugSet.has(w))) {
      unsafeAlerts.push(`${slug}:${pass}:UNSAFE_LINK_WRITE`);
      errors.push(`closed-row reconcile: ${pass} wrote ${slug} although its page link failed the check`);
    }
  }
  if (unsafeAlerts.length > 0) {
    deps.logger.error({ unsafeAlerts }, 'Closed-row reconcile: unsafe-link invariant broken');
    const key = createHash('sha256').update([...unsafeAlerts].sort().join('|')).digest('hex').slice(0, 16);
    try {
      deps.notifyReview?.(
        `Closed-row reconcile: ${unsafeAlerts.length} unsafe-link problem${unsafeAlerts.length === 1 ? '' : 's'}`,
        unsafeAlerts.slice(0, MAX_REVIEW_IN_ALERT).join('\n'),
        `closed-row-reconcile-unsafe-link:${key}`
      );
    } catch (e) {
      deps.logger.warn({ error: e instanceof Error ? e.message : String(e) }, 'Closed-row reconcile: unsafe-link alert failed (non-fatal)');
    }
  }
  if (review.length > 0) {
    deps.logger.warn({ reviewCount: review.length, review }, 'Closed-row reconcile: rows need review');
    // The key follows the identities, not the count: a new problem is never hidden behind an old one, and an
    // unchanged list stays one alert for the Notifier's cooldown.
    const key = createHash('sha256').update([...review].sort().join('|')).digest('hex').slice(0, 16);
    const shown = review.slice(0, MAX_REVIEW_IN_ALERT).join('\n');
    try {
      deps.notifyReview?.(
        `Closed-row reconcile: ${review.length} row${review.length === 1 ? '' : 's'} need review`,
        `${shown}${review.length > MAX_REVIEW_IN_ALERT ? `\n... and ${review.length - MAX_REVIEW_IN_ALERT} more (see the scraper log)` : ''}`,
        `closed-row-reconcile-review:${key}`
      );
    } catch (e) {
      deps.logger.warn({ error: e instanceof Error ? e.message : String(e) }, 'Closed-row reconcile: review alert failed (non-fatal)');
    }
  }
  // Missing rows have their own alert and key: a standing backlog must not hide, or re-fire with, the per-row verdicts above.
  if (missingClosed.length > 0) {
    const key = createHash('sha256').update([...missingIds].sort().join('|')).digest('hex').slice(0, 16);
    const lines = missingClosed.map((m) => `${m.page.pageId} ${m.page.name}`);
    try {
      deps.notifyReview?.(
        `Closed-row reconcile: ${missingClosed.length} list page${missingClosed.length === 1 ? '' : 's'} with no stored row`,
        `${lines.slice(0, MAX_REVIEW_IN_ALERT).join('\n')}${lines.length > MAX_REVIEW_IN_ALERT ? `\n... and ${lines.length - MAX_REVIEW_IN_ALERT} more (see the scraper log)` : ''}`,
        `closed-row-reconcile-missing:${key}`
      );
    } catch (e) {
      deps.logger.warn({ error: e instanceof Error ? e.message : String(e) }, 'Closed-row reconcile: missing-row alert failed (non-fatal)');
    }
  }
  return { success: errors.length === 0, errors, pageLink, bseKey, dates, issueSize, priceBand, registrar, leadManagers, leadManagerCorrections, dateHeal, review, missingPages: missingIds, createdMissing: created };
}
