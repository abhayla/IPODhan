/**
 * Item 2 slice 7 — the composition root: fetch report 82, match, fill.
 *
 * Everything decidable lives in the pure pieces this file wires together
 * (`chittorgarh-report82-fields.ts`, `chittorgarh-issue-type-fill.ts`). This
 * file owns only the parts that need the network and the database, so it is
 * the one piece that cannot be unit-tested without them — kept deliberately
 * thin for that reason.
 *
 * WHY A SEPARATE JOB RATHER THAN A HOOK INSIDE THE ORCHESTRATOR. The scrape
 * orchestrator's job is to write `ipos`. This writes `ipo_details`, a different
 * table with a different writer and a different safety argument (a NULL guard,
 * not a priority engine). Folding it into `scrapeData()` would put two write
 * contracts behind one error path.
 */

import type { OwnPairToBlank, OwnPairBlanker } from './fresh-ofs-issue-size-guard.js';
import { sharesOfferedReadingsSql } from './exchange-shares-offered-reading.js';
import { openIssueSizeConflictsSql, statedIssueTotalsSql } from './issue-size-conflict-readings.js';
import { chittorgarhPageId } from '@ipodhan/shared/repositories';
import { sql } from 'drizzle-orm';
import { OWN_SPLIT_METHODS_SQL } from './fresh-ofs-refresh-decision.js';
import * as schema from '@ipodhan/shared/db/schema';
import { foldListIdentity } from './list-name-fold.js';
import { loadUnsafeLinkVerdicts, type UnsafeLinkVerdicts } from './unsafe-link-slugs-loader.js';
import {
  fetchReport82Merged,
  extractTextFromAnchor,
} from '../scrapers/chittorgarh-scraper.js';
import { collectIssueTypesFromReport } from '../scrapers/chittorgarh-report82-fields.js';
import {
  buildFoldedIndex,
  resolveByFoldedName,
  fillIssueTypesFromReport,
  REPORT82_CONFIDENCE,
  type IssueTypeFillSummary,
  type MatchCandidate,
} from './chittorgarh-issue-type-fill.js';

export interface IssueTypeJobDeps {
  /** Every stored IPO the report could name. Read once; matching is in memory. */
  loadCandidates(): Promise<Array<MatchCandidate & { slug: string; openDate: string | null; verifierUrl?: string | null; hasSplit?: boolean;
    /** OD-180 refresh inputs (fresh/OFS fill only). */
    status?: string | null; storedFresh?: string | null; storedOfs?: string | null; ownFill?: boolean;
    /** OD-237 guard inputs (fresh/OFS fill only). */
    issueSize?: string | null; issueSizeSource?: string | null; issueSizeWitnesses?: unknown; openCriticalIssueSizeConflict?: boolean;
    openIssueSizeConflicts?: unknown; statedIssueTotals?: unknown }>>;
  /** E1675 (OD-204): the stored-link check over ALL stored rows and the report just read. REQUIRED: the fills fail closed without it. */
  loadUnsafeLinks(records: ReadonlyArray<Record<string, unknown>>): Promise<UnsafeLinkVerdicts>;
  /** OD-261: blank the fresh/OFS fill's own pair (fresh/OFS fill only). */
  blankOwnPair(pair: OwnPairToBlank): Promise<'BLANKED' | 'HELD' | 'CHANGED'>;
  /** ADMIN protection: false when the IPO is locked or the field is protected. */
  isWriteAllowed(ipoId: string, issueType: string): Promise<boolean>;
  ensureDetailsRow(ipoId: string, source: string): Promise<boolean>;
  fillIssueTypeIfNull(ipoId: string, issueType: string): Promise<boolean>;
  trackFieldUpdate(row: {
    ipoId: string;
    tableName: string;
    fieldName: string;
    source: string;
    confidence: number;
    dataLineage: unknown;
    updatedBy: string;
    previousValue?: string | null;
    previousSource?: string | null;
    incomingValue?: string | null;
  }): Promise<void>;
  fetchReport(): Promise<ReadonlyArray<Record<string, unknown>>>;
  logger: { info(o: unknown, m: string): void; warn(o: unknown, m: string): void };
}

/** Candidate ids whose stored link failed the check. Candidates are ALL stored rows, so this never narrows the name index. */
export function unsafeIdsOf(candidates: ReadonlyArray<{ id: string; slug: string }>, verdicts: UnsafeLinkVerdicts): ReadonlySet<string> {
  return new Set(candidates.filter((c) => verdicts.slugs.has(c.slug)).map((c) => c.id));
}

export interface IssueTypeJobResult extends IssueTypeFillSummary {
  /** Ids this run wrote that are in the unsafe set. Must be empty: the skip is before the write (E1675). */
  unsafeLinkWrites: string[];
  /** The unsafe-set builder disagreed with the verdict count: every linked row was skipped. */
  unsafeSetSizeMismatch: boolean;
  /** Rows the report returned. ZERO is an error condition, not an empty day. */
  reportRows: number;
  /** Stored IPOs the matcher could choose between. */
  candidates_: number;
  /** Set when the job refused to run; the summary counters are then all zero. */
  abortedReason?: string;
}

/**
 * Read report 82 once, at the ONLY page size it accepts.
 *
 * REPORT82_PAGE_SIZE is not a tuning knob — every other value returns HTTP 200
 * with zero rows and an "Invalid API Call" body. See its comment for the
 * measurement.
 */
/**
 * The fewest rows a real report-82 read can return. NOT zero.
 *
 * A zero-row guard cannot see a SHORT read, and a short read is the likelier
 * failure. `chittorgarh-rights-debt-adapter.ts` hits this SAME report id and
 * assumes the opposite of what this path assumes: it paginates, treating
 * `reportTableData.length === 10` as "there is more" (line ~469). This path
 * measured 231 rows returned in one call at perPage=10 on 2026-09-11. Both
 * cannot be true of the same endpoint, and the difference may be the `v`
 * parameter - that path sends v=20-47, this one v=15-11.
 *
 * Until that is reconciled, this floor is the guard: report 82 lists a whole
 * financial year, so a read returning a page-sized handful is a short read, not
 * a quiet year. 50 is deliberately well below the 231 observed and well above
 * any page size, so it catches the pagination case without tracking the real
 * count.
 */
export const REPORT82_MIN_ROWS = 50;

export async function fetchReport82(opts: { requireAllYears?: boolean; lookbackDays?: number; onFailedYears?: (years: number[]) => void } = {}): Promise<ReadonlyArray<Record<string, unknown>>> {
  // Year-boundary safe: January to March also reads the previous calendar year.
  const data = await fetchReport82Merged(new Date(), undefined, { lookbackDays: opts.lookbackDays });
  if ((data as { error?: unknown }).error) {
    throw new Error(`Chittorgarh report 82 returned an error: ${String((data as { error?: unknown }).error)}`);
  }
  const failedYears = (data as { priorYearsFailed?: number[] }).priorYearsFailed ?? [];
  if (opts.requireAllYears && failedYears.length > 0) {
    throw new Error(`Chittorgarh report 82: prior-year read failed for ${failedYears.join(', ')}; a list missing those years is not judged against`);
  }
  if (failedYears.length > 0) opts.onFailedYears?.(failedYears);
  // The report's own record type is a fixed-key shape; the collector reads it
  // as an open bag of columns, so this widens through `unknown` deliberately.
  return (data.reportTableData ?? []) as unknown as ReadonlyArray<Record<string, unknown>>;
}

export async function runIssueTypeFillJob(deps: IssueTypeJobDeps): Promise<IssueTypeJobResult> {
  const empty: IssueTypeFillSummary = {
    candidates: 0, matched: 0, filled: 0, alreadySet: 0, unmatched: 0, rowsCreated: 0,
    blockedByAdmin: 0, reportAmbiguous: 0, duplicateResolved: 0, noReportDate: 0,
    dateMismatch: 0, dateUnknown: 0, failed: 0, skippedUnsafeLink: 0, writtenIds: [],
  };

  const records = await deps.fetchReport();

  // A ZERO-ROW REPORT IS A BROKEN CALL, NOT A QUIET DAY. The endpoint answers
  // HTTP 200 with an empty list when the request is malformed, so treating
  // "no rows" as "nothing to do" would make a permanently broken job look
  // healthy forever. Report 82 lists the whole financial year; it is never
  // legitimately empty.
  if (records.length < REPORT82_MIN_ROWS) {
    deps.logger.warn(
      { rows: records.length, floor: REPORT82_MIN_ROWS },
      'issue-type fill: report 82 returned FEWER rows than the floor - refusing to treat as a real read'
    );
    return {
      ...empty,
      reportRows: records.length,
      candidates_: 0,
      unsafeLinkWrites: [], unsafeSetSizeMismatch: false,
      abortedReason: `report returned ${records.length} rows, below the floor of ${REPORT82_MIN_ROWS}`,
    };
  }

  // Report 82's Company cell reads "<name> IPO" on 331 of 351 rows (measured
  // 2026-12-12); the fold keeps that word, so "Axiom Gas IPO" never matched the
  // stored "Axiom Gas Limited" and the daily fill matched 1 of 350. The fresh/OFS
  // fill already drops the label; drop it here, once, before matching and grouping.
  const pairs = collectIssueTypesFromReport(records, extractTextFromAnchor).map((p) => ({
    ...p,
    companyName: p.companyName.replace(/\s+IPO\s*$/i, ''),
  }));
  const candidates = await deps.loadCandidates();
  const index = buildFoldedIndex(candidates, foldListIdentity);

  const openDates = new Map(candidates.map((c) => [c.id, c.openDate ?? null]));

  const byPageId = new Map<string, string[]>();
  for (const c of candidates) {
    const id = chittorgarhPageId(c.verifierUrl ?? undefined);
    if (id) byPageId.set(id, [...(byPageId.get(id) ?? []), c.id]);
  }

  const verdicts = await deps.loadUnsafeLinks(records);
  const unsafe = unsafeIdsOf(candidates, verdicts);
  deps.logger.info({ verdictCounts: verdicts.counts, unsafeLinkSkipped: unsafe.size, sizeMismatch: verdicts.sizeMismatch }, 'issue-type fill: stored page link verdicts');
  const summary = await fillIssueTypesFromReport(pairs, {
    isUnsafeLink: (ipoId) => unsafe.has(ipoId),
    resolveByPageId: (pageId) => {
      const ids = byPageId.get(pageId);
      return ids && ids.length === 1 ? ids[0] : null;
    },
    resolveIpoId: async (companyName) => resolveByFoldedName(companyName, index, foldListIdentity),
    foldKey: foldListIdentity,
    storedOpenDate: async (ipoId) => openDates.get(ipoId) ?? null,
    isWriteAllowed: deps.isWriteAllowed,
    ensureDetailsRow: (ipoId) => deps.ensureDetailsRow(ipoId, 'CHITTORGARH'),
    fillIssueTypeIfNull: deps.fillIssueTypeIfNull,
    trackFieldUpdate: deps.trackFieldUpdate,
    logger: deps.logger,
  });

  deps.logger.info(
    { ...summary, reportRows: records.length, storedCandidates: candidates.length, confidence: REPORT82_CONFIDENCE },
    'issue-type fill complete'
  );
  return {
    ...summary, reportRows: records.length, candidates_: candidates.length,
    unsafeLinkWrites: summary.writtenIds.filter((id) => unsafe.has(id)), unsafeSetSizeMismatch: verdicts.sizeMismatch,
  };
}

/** Live wiring. Kept apart from the job so the job stays testable. */
export function makeIssueTypeJobDeps(
  db: { execute: (q: unknown) => Promise<{ rows: Array<Record<string, unknown>> }> },
  writer: OwnPairBlanker & {
    insertIfMissing?(ipoId: string, values: Record<string, unknown>): Promise<boolean>;
    fillIssueTypeIfNull?(ipoId: string, issueType: string): Promise<boolean>;
  },
  fieldSources: { trackFieldUpdate(input: never): Promise<unknown> },
  protectionFilter: (
    ipoId: string,
    table: string,
    data: Record<string, unknown>,
    scraperName: string
  ) => Promise<{ filtered: Record<string, unknown> }>,
  logger: IssueTypeJobDeps['logger']
): IssueTypeJobDeps {
  return {
    fetchReport: fetchReport82,
    loadUnsafeLinks: (records) => loadUnsafeLinkVerdicts(db as never, records),
    async isWriteAllowed(ipoId, issueType) {
      // The admin layer every other ipo_details write door passes through. A
      // locked IPO returns an EMPTY `filtered`, which is the refusal.
      //
      // Probe with the REAL value, not a hardcoded one. A refusal writes an
      // admin notification carrying `attemptedValue`, so probing with a
      // hardcoded 'BOOK_BUILDING' would file "CHITTORGARH attempted to write
      // BOOK_BUILDING" every cycle for a locked IPO whose actual report value is
      // FIXED_PRICE - a refusal that is correct paired with an audit record that
      // is a lie. Round 2 of the review caught it.
      const res = await protectionFilter(ipoId, 'ipo_details', { issueType }, 'CHITTORGARH');
      return Object.keys(res?.filtered ?? {}).length > 0;
    },
    async blankOwnPair(pair: OwnPairToBlank) {
      if (!writer.blankOwnFreshOfsPair) throw new Error('ipoDetailsWriter.blankOwnFreshOfsPair is not implemented - fresh/OFS fill cannot blank');
      return writer.blankOwnFreshOfsPair(pair);
    },
    async loadCandidates() {
      // Only IPOs whose issue_type is not already set have anything to gain, but
      // the index must hold ALL of them: a name that folds onto an
      // already-filled row is an AMBIGUITY the matcher has to see, not a miss.
      const res = await db.execute(
        sql`select i.id::text as id, i.slug as slug, i.company_name as "companyName",
                   to_char(i.open_date, 'YYYY-MM-DD') as "openDate",
                   i.verifier_url as "verifierUrl", i.status::text as "status",
                   exists (select 1 from ${schema.ipoDetails} d where d.ipo_id = i.id
                           and (d.fresh_issue is not null and d.ofs_issue is not null)) as "hasSplit",
                   (select d.fresh_issue::text from ${schema.ipoDetails} d where d.ipo_id = i.id) as "storedFresh",
                   (select d.ofs_issue::text from ${schema.ipoDetails} d where d.ipo_id = i.id) as "storedOfs",
                   (select count(*) from ${schema.fieldSources} f
                     where f.ipo_id = i.id and f.table_name = 'ipo_details' and f.row_key = ''
                       and f.field_name in ('freshIssue', 'ofsIssue') and f.source = 'CHITTORGARH'
                       and f.data_lineage->>'method' in (${sql.raw(OWN_SPLIT_METHODS_SQL)})) = 2 as "ownFill",
                   i.issue_size::text as "issueSize",
                   (select f.source::text from ${schema.fieldSources} f
                     where f.ipo_id = i.id and f.table_name = 'ipos' and f.field_name = 'issueSize' and f.row_key = '' limit 1) as "issueSizeSource",
                   ${sharesOfferedReadingsSql()} as "issueSizeWitnesses",
                   exists (select 1 from ${schema.dataConflicts} c
                     where c.ipo_id = i.id and c.table_name = 'ipos' and c.field_name = 'issueSize'
                       and c.severity = 'CRITICAL' and c.resolved_at is null) as "openCriticalIssueSizeConflict",
                   ${openIssueSizeConflictsSql()} as "openIssueSizeConflicts",
                   ${statedIssueTotalsSql()} as "statedIssueTotals"
            from ${schema.ipos} i`
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        slug: String(r.slug ?? ''),
        companyName: String(r.companyName ?? ''),
        openDate: r.openDate == null ? null : String(r.openDate),
        verifierUrl: r.verifierUrl == null ? null : String(r.verifierUrl),
        hasSplit: r.hasSplit === true,
        status: r.status == null ? null : String(r.status),
        storedFresh: r.storedFresh == null ? null : String(r.storedFresh),
        storedOfs: r.storedOfs == null ? null : String(r.storedOfs),
        ownFill: r.ownFill === true,
        issueSize: r.issueSize == null ? null : String(r.issueSize),
        issueSizeSource: r.issueSizeSource == null ? null : String(r.issueSizeSource),
        issueSizeWitnesses: r.issueSizeWitnesses ?? null,
        openCriticalIssueSizeConflict: r.openCriticalIssueSizeConflict === true,
        openIssueSizeConflicts: r.openIssueSizeConflicts ?? null,
        statedIssueTotals: r.statedIssueTotals ?? null,
      }));
    },
    async ensureDetailsRow(ipoId, source) {
      // THROW, never return false. Both methods are optional on IpoDetailsWriter,
      // and returning false for an ABSENT writer made "the writer is not wired"
      // report as alreadySet=231, filled=0, success - the exact inverse of the
      // truth, and a green log. A future reader deletes a guard like that in
      // good faith. An absent writer is a wiring bug and must be loud.
      if (!writer.insertIfMissing) {
        throw new Error('ipoDetailsWriter.insertIfMissing is not implemented - issue-type fill cannot create rows');
      }
      return writer.insertIfMissing(ipoId, { dataSource: source });
    },
    async fillIssueTypeIfNull(ipoId, issueType) {
      if (!writer.fillIssueTypeIfNull) {
        throw new Error('ipoDetailsWriter.fillIssueTypeIfNull is not implemented - issue-type fill cannot write');
      }
      return writer.fillIssueTypeIfNull(ipoId, issueType);
    },
    async trackFieldUpdate(row) {
      await fieldSources.trackFieldUpdate(row as never);
    },
    logger,
  };
}
