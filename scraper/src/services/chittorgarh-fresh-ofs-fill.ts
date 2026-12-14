/**
 * Fill `ipo_details.fresh_issue` and `ofs_issue` from Chittorgarh report 82.
 *
 * The report has always carried "Fresh Capital" and "Offer for sale" columns;
 * the scraper read neither, so 12 of 33 staging IPOs showed no split (Lalbaba:
 * Rs 287 cr OFS, blank). Same door as the issue-type fill and the same safety
 * argument: this path has NO priority engine, so a Chittorgarh value is made
 * harmless instead of ranked. It fills only where BOTH columns are NULL (so a
 * filing / NSE / admin value is never overwritten), refuses an admin-held or
 * locked IPO, and refuses a split that does not reconcile (the report-side
 * check lives in `collectFreshOfsFromReport`). Pair is written whole or not.
 */

import { openDateIdentity } from './open-date-identity.js';
import { foldListIdentity } from './list-name-fold.js';
import { chittorgarhPageId } from '@ipodhan/shared/repositories';
import { extractTextFromAnchor } from '../scrapers/chittorgarh-scraper.js';
import { collectFreshOfsFromReport, type Report82FreshOfs } from '../scrapers/chittorgarh-report82-fields.js';
import { buildFoldedIndex, resolveByFoldedName, REPORT82_CONFIDENCE } from './chittorgarh-issue-type-fill.js';
import { REPORT82_MIN_ROWS, unsafeIdsOf, type IssueTypeJobDeps } from './chittorgarh-issue-type-job.js';

export interface FreshOfsJobDeps extends Pick<IssueTypeJobDeps,
  'loadCandidates' | 'loadUnsafeLinks' | 'ensureDetailsRow' | 'trackFieldUpdate' | 'fetchReport' | 'logger'> {
  /** ADMIN protection: false when the IPO is locked or either field is protected. */
  isWriteAllowed(ipoId: string, values: { freshIssue: string; ofsIssue: string }): Promise<boolean>;
  /** Guarded writer: fills NULL legs only (a stored leg must agree with the report); true when it wrote. */
  fillFreshOfsIfNull(ipoId: string, values: { freshIssue: string; ofsIssue: string }): Promise<{ fresh: boolean; ofs: boolean }>;
}

export interface FreshOfsFillSummary {
  reportRows: number;
  withSplit: number;
  /** Split printed but fresh + OFS did not match the issue amount: withheld, with reasons logged. */
  refusedReconciliation: number;
  matched: number;
  unmatched: number;
  /** Matched, but the row's stored page link failed the link check (E1675): nothing written. */
  skippedUnsafeLink: number;
  writtenIds: string[];
  filled: number;
  /** Matched, but a value was already stored: left alone. */
  alreadySet: number;
  blockedByAdmin: number;
  dateMismatch: number;
  /** Name match refused because an open date is blank on one side (B10). A page-id match is identity already. */
  dateUnknown: number;
  /** Two report rows fold together and disagree, or a second row hits an IPO already handled. */
  reportAmbiguous: number;
  failed: number;
  /** Ids this run wrote that are in the unsafe set. Must be empty: the skip is before the write (E1675). */
  unsafeLinkWrites: string[];
  /** The unsafe-set builder disagreed with the verdict count: every linked row was skipped. */
  unsafeSetSizeMismatch: boolean;
  abortedReason?: string;
}

export async function runFreshOfsFillJob(deps: FreshOfsJobDeps): Promise<FreshOfsFillSummary> {
  const s: FreshOfsFillSummary = {
    reportRows: 0, withSplit: 0, refusedReconciliation: 0, matched: 0, unmatched: 0, skippedUnsafeLink: 0, writtenIds: [],
    filled: 0, alreadySet: 0, blockedByAdmin: 0, dateMismatch: 0, dateUnknown: 0, reportAmbiguous: 0, failed: 0,
    unsafeLinkWrites: [], unsafeSetSizeMismatch: false,
  };
  const records = await deps.fetchReport();
  s.reportRows = records.length;
  // Same short-read guard as the issue-type fill: a 200 with a handful of rows is a broken call.
  if (records.length < REPORT82_MIN_ROWS) {
    s.abortedReason = `report returned ${records.length} rows, below the floor of ${REPORT82_MIN_ROWS}`;
    return s;
  }

  const read = collectFreshOfsFromReport(records, extractTextFromAnchor);
  s.withSplit = read.rows.length;
  s.refusedReconciliation = read.refused.length;
  for (const r of read.refused) deps.logger.warn(r, 'fresh/OFS fill: split does not reconcile with the issue amount - withheld');

  const candidates = await deps.loadCandidates();
  const verdicts = await deps.loadUnsafeLinks(records);
  const unsafe = unsafeIdsOf(candidates, verdicts);
  s.unsafeSetSizeMismatch = verdicts.sizeMismatch;
  const isUnsafeLink = (id: string) => unsafe.has(id);
  // Identity first: the report row's own page id against the stored verifier URL (OD-85). Names do not
  // match - the report says "Lalbaba Engineering IPO", the stored row "Lalbaba Engineering Ltd." - so the
  // name fold (with the trailing "IPO" dropped) is only the fallback for rows that hold no page id.
  const dropIpo = (n: string) => foldListIdentity(n.replace(/\s+IPO\s*$/i, ''));
  // The name fallback sees ONLY stored rows that hold no page id: a stored row with a DIFFERENT page id is a
  // different issue (a refile) and must never be reached by name.
  const index = buildFoldedIndex(candidates.filter((c) => !chittorgarhPageId(c.verifierUrl ?? undefined)), foldListIdentity);
  const byPageId = new Map<string, string[]>();
  for (const c of candidates) {
    const id = chittorgarhPageId(c.verifierUrl ?? undefined);
    if (id) byPageId.set(id, [...(byPageId.get(id) ?? []), c.id]);
  }
  const hasSplit = new Set(candidates.filter((c) => c.hasSplit).map((c) => c.id));
  const openDates = new Map(candidates.map((c) => [c.id, c.openDate ?? null]));

  const byKey = new Map<string, Report82FreshOfs[]>();
  for (const row of read.rows) {
    const k = row.pageId ?? dropIpo(row.companyName);
    byKey.set(k, [...(byKey.get(k) ?? []), row]);
  }
  const handled = new Set<string>();

  for (const [key, group] of byKey) {
    const row = group[0];
    if (group.some((g) => g.freshIssue !== row.freshIssue || g.ofsIssue !== row.ofsIssue)) {
      s.reportAmbiguous++;
      deps.logger.warn({ companyName: row.companyName }, 'fresh/OFS fill: two report rows fold together and disagree - refusing both');
      continue;
    }
    const byId = row.pageId ? byPageId.get(row.pageId) : undefined;
    const ipoId = byId ? (byId.length === 1 ? byId[0] : null) : resolveByFoldedName(row.companyName.replace(/\s+IPO\s*$/i, ''), index, foldListIdentity);
    if (!ipoId || !key) { s.unmatched++; continue; }
    s.matched++;
    if (isUnsafeLink(ipoId)) {
      s.skippedUnsafeLink++;
      deps.logger.warn({ ipoId, companyName: row.companyName }, 'fresh/OFS fill: stored page link failed the link check - nothing written (E1675)');
      continue;
    }
    if (handled.has(ipoId)) { s.reportAmbiguous++; continue; }

    // A name match is not an identity match: a refile of the same company has another open date.
    const storedOpen = openDates.get(ipoId) ?? null;
    const identity = openDateIdentity(row.openDate, storedOpen);
    if (identity === 'mismatch') {
      s.dateMismatch++;
      deps.logger.warn({ ipoId, companyName: row.companyName, reportOpenDate: row.openDate, storedOpenDate: storedOpen },
        'fresh/OFS fill: open dates disagree - refusing, this is a different issue');
      continue;
    }
    // A Chittorgarh page id already proves identity; only a NAME match needs the date (B10).
    if (identity === 'unknown' && !byId) {
      s.dateUnknown++;
      deps.logger.warn({ ipoId, companyName: row.companyName, reportOpenDate: row.openDate ?? null, storedOpenDate: storedOpen },
        'fresh/OFS fill: open date blank on one side of a name match - refusing, identity unproven (B10)');
      continue;
    }
    handled.add(ipoId);

    const values = { freshIssue: row.freshIssue, ofsIssue: row.ofsIssue };
    let written = { fresh: false, ofs: false };
    // Already holds a value: nothing to fill, so do NOT run the admin probe. Every probe of a held or
    // locked IPO appends a blocked-update notification (no dedupe), which would repeat every cycle.
    if (hasSplit.has(ipoId)) { s.alreadySet++; continue; }
    try {
      if (!(await deps.isWriteAllowed(ipoId, values))) { s.blockedByAdmin++; continue; }
      await deps.ensureDetailsRow(ipoId, 'CHITTORGARH');
      const wrote = await deps.fillFreshOfsIfNull(ipoId, values);
      if (!wrote.fresh && !wrote.ofs) { s.alreadySet++; continue; }
      s.filled++;
      s.writtenIds.push(ipoId);
      written = wrote;
    } catch (err) {
      s.failed++;
      deps.logger.warn({ ipoId, companyName: row.companyName, err }, 'fresh/OFS fill: write failed');
      continue;
    }
    // Provenance follows a real write only. If it throws, the value is already stored: log, do not count failed.
    // Provenance per leg actually written: the other leg keeps its own source (e.g. a DRHP value).
    for (const [fieldName, column, did] of [['freshIssue', 'Fresh Capital (Rs.cr.)', written.fresh], ['ofsIssue', 'Offer for sale (Rs.cr.)', written.ofs]] as const) {
      if (!did) continue;
      try {
        await deps.trackFieldUpdate({
          ipoId, tableName: 'ipo_details', fieldName, source: 'CHITTORGARH', confidence: REPORT82_CONFIDENCE,
          dataLineage: { method: 'CHITTORGARH_REPORT_82', field: column }, updatedBy: 'CHITTORGARH_FRESH_OFS_FILL',
        });
      } catch (err) {
        deps.logger.warn({ ipoId, fieldName, err }, 'fresh/OFS fill: value written but its provenance row was NOT');
      }
    }
  }
  s.unsafeLinkWrites = s.writtenIds.filter((id) => unsafe.has(id));
  deps.logger.info({ ...s, writtenIds: s.writtenIds.length }, 'fresh/OFS fill complete');
  return s;
}

/** Live wiring on top of the issue-type deps (same candidates, details-row creator, provenance, logger). */
export function makeFreshOfsJobDeps(
  base: IssueTypeJobDeps,
  writer: { fillFreshOfsIfNull?(ipoId: string, values: { freshIssue: string; ofsIssue: string }): Promise<{ fresh: boolean; ofs: boolean }> },
  protectionFilter: (ipoId: string, table: string, data: Record<string, unknown>, scraperName: string)
    => Promise<{ filtered: Record<string, unknown> }>
): FreshOfsJobDeps {
  let report: Promise<ReadonlyArray<Record<string, unknown>>> | undefined;
  return {
    ...base,
    fetchReport: () => (report ??= base.fetchReport()),
    async isWriteAllowed(ipoId, values) {
      // Probe with the REAL values (a refusal files an admin notification quoting them). Both must survive.
      const res = await protectionFilter(ipoId, 'ipo_details', { ...values }, 'CHITTORGARH');
      const kept = Object.keys(res?.filtered ?? {});
      return kept.includes('freshIssue') && kept.includes('ofsIssue');
    },
    async fillFreshOfsIfNull(ipoId, values) {
      if (!writer.fillFreshOfsIfNull) throw new Error('ipoDetailsWriter.fillFreshOfsIfNull is not implemented - fresh/OFS fill cannot write');
      return writer.fillFreshOfsIfNull(ipoId, values);
    },
  };
}
