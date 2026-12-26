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
 * check, including the reserved-part rule, lives in `collectFreshOfsFromReport`).
 * Pair is written whole or not.
 */

import { shouldRefreshOwnSplit, decideNetOwnPair, SPLIT_TOLERANCE } from './fresh-ofs-refresh-decision.js';
import { decideSplitAgainstIssueSize, pairContradictsIssueSize, type OwnPairToBlank } from './fresh-ofs-issue-size-guard.js';
import { openDateIdentity } from './open-date-identity.js';
import { foldListIdentity } from './list-name-fold.js';
import { chittorgarhPageId } from '@ipodhan/shared/repositories';
import { extractTextFromAnchor } from '../scrapers/chittorgarh-scraper.js';
import { collectFreshOfsFromReport, type Report82FreshOfs, type Report82UnprovableSplit } from '../scrapers/chittorgarh-report82-fields.js';
import { buildFoldedIndex, resolveByFoldedName, REPORT82_CONFIDENCE } from './chittorgarh-issue-type-fill.js';
import { readChittorgarhIssueStructure } from '../scrapers/chittorgarh-detail-issue-structure.js';
import { fetchChittorgarhDetailHtml } from '../scrapers/chittorgarh-detail-sector.js';
import { proveReservedPartPair } from './fresh-ofs-reserved-part-proof.js';
import { REPORT82_MIN_ROWS, unsafeIdsOf, type IssueTypeJobDeps } from './chittorgarh-issue-type-job.js';

export interface FreshOfsJobOptions {
  /** One-time repair of stored net pairs, LISTED rows included. Nothing else is written. */
  repairNetPairs?: boolean;
}

export interface FreshOfsJobDeps extends Pick<IssueTypeJobDeps,
  'loadCandidates' | 'loadUnsafeLinks' | 'ensureDetailsRow' | 'trackFieldUpdate' | 'fetchReport' | 'logger'> {
  /** ADMIN protection: false when the IPO is locked or either field is protected. */
  isWriteAllowed(ipoId: string, values: { freshIssue: string; ofsIssue: string }): Promise<boolean>;
  /** Guarded writer: fills NULL legs only (a stored leg must agree with the report); true when it wrote. */
  fillFreshOfsIfNull(ipoId: string, values: { freshIssue: string; ofsIssue: string }): Promise<{ fresh: boolean; ofs: boolean }>;
  /** OD-180: replace the fill's own earlier pair (compare-and-swap, silent hold check). */
  refreshFreshOfsFromOwnReport(ipoId: string, expectedOld: { fresh: string; ofs: string }, next: { freshIssue: string; ofsIssue: string },
    opts?: { anyStatus?: boolean })
    : Promise<{ wrote: false; reason: string } | { wrote: true; old: { fresh: string; ofs: string } }>;
  /** OD-261: blank the fill's own pair (and its provenance) because it contradicts the stored issue size. */
  blankOwnPair(pair: OwnPairToBlank): Promise<'BLANKED' | 'HELD' | 'CHANGED'>;
  /** The issue's own page, read only to prove a net pair's market maker part; absent = no proof is attempted. */
  readIssuePage?(url: string): Promise<string>;
  /** OD-75: a LISTED/other-status own-source difference is kept and recorded (INFO, upsert per field). */
  recordOwnSplitChange(ipoId: string, fieldName: 'freshIssue' | 'ofsIssue', stored: string, report: string): Promise<void>;
}

export interface FreshOfsFillSummary {
  reportRows: number;
  withSplit: number;
  /** Split printed but fresh + OFS did not match the issue amount: withheld, with reasons logged. */
  refusedReconciliation: number;
  /** A reserved part neither leg can be shown to hold: no figure stored. */
  unprovableReservedPart: number;
  /** Own net pairs on LISTED rows, waiting for the repair run. */
  netKeptListedIds: string[];
  /** Repair run only: net pairs left as they are because OD-366's checks did not hold. */
  netRefusedIds: string[];
  matched: number;
  unmatched: number;
  /** Matched, but the row's stored page link failed the link check (E1675): nothing written. */
  skippedUnsafeLink: number;
  writtenIds: string[];
  filled: number;
  /** Matched, but a value was already stored: left alone. */
  alreadySet: number;
  /** OD-180: ids whose own earlier pair was replaced this run (ids, not a bare count). */
  refreshedIds: string[];
  /** OD-180: differing own pair kept because the IPO is LISTED/other; OD-75 row recorded. */
  keptListedIds: string[];
  /** OD-180: refresh decided but not written, with the reason (held / pair_changed / status / provenance / no_pair). */
  refreshNotWritten: Array<{ id: string; reason: string }>;
  /** OD-261: own pairs blanked because they contradict the stored issue size and could not be replaced. */
  blankedContradictingIds: string[];
  blockedByAdmin: number;
  dateMismatch: number;
  /** Name match refused because an open date is blank on one side (B10). A page-id match is identity already. */
  dateUnknown: number;
  /** Two report rows fold together and disagree, or a second row hits an IPO already handled. */
  reportAmbiguous: number;
  /** OD-237: split withheld because the stored issue size could not verify it, by verdict. */
  withheldByIssueSize: Record<string, number>;
  failed: number;
  /** Ids this run wrote that are in the unsafe set. Must be empty: the skip is before the write (E1675). */
  unsafeLinkWrites: string[];
  /** The unsafe-set builder disagreed with the verdict count: every linked row was skipped. */
  unsafeSetSizeMismatch: boolean;
  abortedReason?: string;
}

export async function runFreshOfsFillJob(deps: FreshOfsJobDeps, options: FreshOfsJobOptions = {}): Promise<FreshOfsFillSummary> {
  const repair = options.repairNetPairs === true;
  const s: FreshOfsFillSummary = {
    reportRows: 0, withSplit: 0, refusedReconciliation: 0, unprovableReservedPart: 0, netKeptListedIds: [], netRefusedIds: [], matched: 0, unmatched: 0, skippedUnsafeLink: 0, writtenIds: [],
    filled: 0, alreadySet: 0, refreshedIds: [], keptListedIds: [], refreshNotWritten: [], blankedContradictingIds: [], blockedByAdmin: 0, dateMismatch: 0, dateUnknown: 0, reportAmbiguous: 0, withheldByIssueSize: {}, failed: 0,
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
  s.unprovableReservedPart = read.unprovable.length;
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
  const byId0 = new Map(candidates.map((c) => [c.id, c]));
  const openDates = new Map(candidates.map((c) => [c.id, c.openDate ?? null]));

  type Row = Report82FreshOfs | Report82UnprovableSplit;
  const figure = (r: Row) => ('freshIssue' in r ? `${r.freshIssue}|${r.ofsIssue}` : `?|${r.totalIssue}`);
  const byKey = new Map<string, Row[]>();
  for (const row of [...read.rows, ...read.unprovable]) {
    const k = row.pageId ?? dropIpo(row.companyName);
    byKey.set(k, [...(byKey.get(k) ?? []), row]);
  }
  const handled = new Set<string>();

  const applyRefresh = async (
    ipoId: string, c: { storedFresh?: string | null; storedOfs?: string | null }, companyName: string,
    values: { freshIssue: string; ofsIssue: string }, anyStatus: boolean, proof?: Record<string, unknown>
  ): Promise<void> => {
    try {
      const old = { fresh: String(c.storedFresh), ofs: String(c.storedOfs) };
      const res = anyStatus
        ? await deps.refreshFreshOfsFromOwnReport(ipoId, old, values, { anyStatus })
        : await deps.refreshFreshOfsFromOwnReport(ipoId, old, values);
      if (res.wrote === false) { s.refreshNotWritten.push({ id: ipoId, reason: res.reason }); s.alreadySet++; return; }
      s.refreshedIds.push(ipoId);
      for (const [fieldName, column, oldV, newV] of [['freshIssue', 'Fresh Capital (Rs.cr.)', res.old.fresh, values.freshIssue], ['ofsIssue', 'Offer for sale (Rs.cr.)', res.old.ofs, values.ofsIssue]] as const) {
        if (Number(oldV) === Number(newV)) continue; // OD-73: an unchanged leg is never re-stamped
        try {
          await deps.trackFieldUpdate({
            ipoId, tableName: 'ipo_details', fieldName, source: 'CHITTORGARH', confidence: REPORT82_CONFIDENCE,
            dataLineage: proof ?? { method: 'CHITTORGARH_REPORT_82', field: column }, updatedBy: 'CHITTORGARH_FRESH_OFS_FILL',
            previousValue: oldV, previousSource: 'CHITTORGARH', incomingValue: newV,
          });
        } catch (err) {
          deps.logger.warn({ ipoId, fieldName, err }, 'fresh/OFS refresh: value written but its provenance row was NOT');
        }
      }
    } catch (err) {
      s.failed++;
      deps.logger.warn({ ipoId, companyName, err }, 'fresh/OFS refresh: failed');
    }
  };

  // A net pair the report cannot prove: the issue's own page states both whole legs and the market maker's shares.
  // UNREAD (the page did not answer) keeps the stored pair; a value is never blanked without looking.
  const proveFromPage = async (
    c: { id: string; issueSize?: string | null; openCriticalIssueSizeConflict?: boolean; verifierUrl?: string | null; storedFresh?: string | null; storedOfs?: string | null },
    pageUrl: string | null | undefined
  ) => {
    const url = [pageUrl, c.verifierUrl].find((u) => u?.startsWith('https://www.chittorgarh.com/ipo/'));
    if (!deps.readIssuePage || !url || c.openCriticalIssueSizeConflict) return null;
    let html: string;
    try {
      html = await deps.readIssuePage(url);
    } catch (err) {
      s.failed++;
      deps.logger.warn({ ipoId: c.id, url, err }, 'fresh/OFS fill: issue page not read, stored pair left as it is');
      return 'UNREAD' as const;
    }
    const page = readChittorgarhIssueStructure(html);
    // A page that answered without its record (a challenge or error page) is unread, not a page that disproves.
    // A record that contradicts itself is refused with a reason: that page was read, and proves nothing.
    if (!page.totalShares && !page.refused.length) {
      s.failed++;
      deps.logger.warn({ ipoId: c.id, url }, 'fresh/OFS fill: issue page holds no issue record, stored pair left as it is');
      return 'UNREAD' as const;
    }
    const pair = proveReservedPartPair({ page, issueSize: c.issueSize, stored: { fresh: c.storedFresh, ofs: c.storedOfs } });
    if (!pair) return null;
    const { freshIssue, ofsIssue, marketMakerShares, price } = pair;
    return { values: { freshIssue, ofsIssue }, lineage: { method: 'CHITTORGARH_DETAIL_RESERVED_PART', url, marketMakerShares, price } };
  };

  for (const [key, group] of byKey) {
    const row = group[0];
    if (group.some((g) => figure(g) !== figure(row))) {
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

    // null: the report cannot state this IPO's full fresh / OFS figures.
    const values = 'freshIssue' in row ? { freshIssue: row.freshIssue, ofsIssue: row.ofsIssue } : null;
    const wholeIssue = 'reservedPartAdded' in row && row.reservedPartAdded;
    // OD-237: the report's split is checked against the STORED issue size, not against the report's own total.
    // Applied where a value would be written (fill, OD-180 replace); a row that keeps what it holds is not judged here.
    const withheldByIssueSize = (): boolean => {
      if (!values) return true;
      const cand = byId0.get(ipoId);
      const guard = decideSplitAgainstIssueSize({
        issueSize: cand?.issueSize, issueSizeSource: cand?.issueSizeSource,
        issueSizeWitnesses: Array.isArray(cand?.issueSizeWitnesses) ? (cand?.issueSizeWitnesses as never) : null,
        openCriticalIssueSizeConflict: cand?.openCriticalIssueSizeConflict === true, fresh: values.freshIssue, ofs: values.ofsIssue, wholeIssue,
        openIssueSizeConflicts: Array.isArray(cand?.openIssueSizeConflicts) ? (cand?.openIssueSizeConflicts as never) : null,
        statedIssueTotals: Array.isArray(cand?.statedIssueTotals) ? (cand?.statedIssueTotals as never) : null,
      });
      if (guard === 'WRITE') return false;
      s.withheldByIssueSize[guard] = (s.withheldByIssueSize[guard] ?? 0) + 1;
      deps.logger.warn({ ipoId, slug: cand?.slug, verdict: guard }, 'fresh/OFS fill: split withheld, stored issue size cannot verify it (OD-237)');
      return true;
    };
    let written = { fresh: false, ofs: false };
    // Already holds a value: nothing to fill, so do NOT run the admin probe. Every probe of a held or
    // locked IPO appends a blocked-update notification (no dedupe), which would repeat every cycle.
    if (hasSplit.has(ipoId)) {
      // OD-180 refresh branch. No isWriteAllowed probe here (it files a notification per call): the writer's
      // hold check is silent. Only the fill's own earlier pair is ever replaced.
      const c = byId0.get(ipoId);
      const blank = async (verdict: OwnPairToBlank['verdict']) => {
        try {
          const out = await deps.blankOwnPair({
            ipoId, fresh: String(c?.storedFresh), ofs: String(c?.storedOfs), issueSize: c?.issueSize ?? null,
            issueSizeSource: c?.issueSizeSource ?? null, verdict,
          });
          if (out === 'BLANKED') s.blankedContradictingIds.push(ipoId);
          else { s.refreshNotWritten.push({ id: ipoId, reason: out === 'HELD' ? 'held' : 'pair_changed' }); s.alreadySet++; }
        } catch (err) {
          s.failed++;
          deps.logger.warn({ ipoId, companyName: row.companyName, err }, 'fresh/OFS fill: blanking a wrong pair failed');
        }
      };
      // OD-261: an own pair outside the band of the page's issue size cannot stay (Anjali Labtech, 1,225 cr on a
      // 1,100 cr issue). Replaced below when the new pair is verified, otherwise blanked, whatever the status.
      const size = Number(c?.issueSize);
      const contradicts = c?.ownFill === true && pairContradictsIssueSize(c.storedFresh, c.storedOfs, size, c.issueSizeSource);
      const net = c ? decideNetOwnPair({
        ownFill: c.ownFill === true, stored: { fresh: c.storedFresh ?? null, ofs: c.storedOfs ?? null },
        totalIssue: row.totalIssue, status: c.status, repair, reservedPart: !values || wholeIssue,
      }) : 'NOT_NET';
      // A pair that also contradicts the issue size does not wait for the repair: OD-261 blanks it below.
      if (c && net === 'KEEP_LISTED' && !contradicts) { s.netKeptListedIds.push(ipoId); s.alreadySet++; continue; }
      if (c && net === 'CORRECT') {
        // OD-366 repair run: only the page proof writes, and a row it refuses is listed and left, never blanked.
        if (repair) {
          const checked = await proveFromPage(c, row.pageUrl);
          if (checked && checked !== 'UNREAD') await applyRefresh(ipoId, c, row.companyName, checked.values, true, checked.lineage);
          else {
            s.netRefusedIds.push(ipoId);
            deps.logger.warn({ ipoId, companyName: row.companyName }, 'fresh/OFS repair: row refused (OD-366), left as it is');
          }
          continue;
        }
        if (values && !withheldByIssueSize()) { await applyRefresh(ipoId, c, row.companyName, values, repair); continue; }
        const proven = await proveFromPage(c, row.pageUrl);
        if (proven === 'UNREAD') continue;
        if (proven) await applyRefresh(ipoId, c, row.companyName, proven.values, repair, proven.lineage);
        else await blank('NET_OF_RESERVED_PART');
        continue;
      }
      if (repair) continue;
      const verdict = c && values ? shouldRefreshOwnSplit({
        stored: { fresh: c.storedFresh ?? null, ofs: c.storedOfs ?? null },
        report: { fresh: values.freshIssue, ofs: values.ofsIssue }, status: c.status, ownFill: c.ownFill === true,
      }) : 'KEEP';
      if (c && contradicts && !(verdict === 'REFRESH' && !withheldByIssueSize())) {
        await blank('SPLIT_OUTSIDE_ISSUE_SIZE_BAND');
        continue;
      }
      if (verdict === 'KEEP' || !c || !values) { s.alreadySet++; continue; }
      try {
        if (verdict === 'KEEP_LISTED') {
          s.keptListedIds.push(ipoId);
          const tol = SPLIT_TOLERANCE * (Number(values.freshIssue) + Number(values.ofsIssue));
          if (Math.abs(Number(c.storedFresh) - Number(values.freshIssue)) > tol) await deps.recordOwnSplitChange(ipoId, 'freshIssue', String(c.storedFresh), values.freshIssue);
          if (Math.abs(Number(c.storedOfs) - Number(values.ofsIssue)) > tol) await deps.recordOwnSplitChange(ipoId, 'ofsIssue', String(c.storedOfs), values.ofsIssue);
          s.alreadySet++;
          continue;
        }
        // A contradicting pair reaches here only after the guard already passed above.
        if (!contradicts && withheldByIssueSize()) continue;
        await applyRefresh(ipoId, c, row.companyName, values, false);
      } catch (err) {
        s.failed++;
        deps.logger.warn({ ipoId, companyName: row.companyName, err }, 'fresh/OFS refresh: failed');
      }
      continue;
    }
    if (repair || !values) continue;
    try {
      if (withheldByIssueSize()) continue;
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
  deps.logger.info({ refreshedIds: s.refreshedIds, keptListedIds: s.keptListedIds, refreshNotWritten: s.refreshNotWritten, blankedContradictingIds: s.blankedContradictingIds, netKeptListedIds: s.netKeptListedIds }, 'fresh/OFS refresh (OD-180): ids this run');
  return s;
}

/** Live wiring on top of the issue-type deps (same candidates, details-row creator, provenance, logger). */
export function makeFreshOfsJobDeps(
  base: IssueTypeJobDeps,
  writer: {
    fillFreshOfsIfNull?(ipoId: string, values: { freshIssue: string; ofsIssue: string }): Promise<{ fresh: boolean; ofs: boolean }>;
    refreshFreshOfsFromOwnReport?: FreshOfsJobDeps['refreshFreshOfsFromOwnReport'];
  },
  conflicts: { upsertConflict(input: Record<string, any>): Promise<unknown> },
  protectionFilter: (ipoId: string, table: string, data: Record<string, unknown>, scraperName: string)
    => Promise<{ filtered: Record<string, unknown> }>
): FreshOfsJobDeps {
  let report: Promise<ReadonlyArray<Record<string, unknown>>> | undefined;
  return {
    ...base,
    fetchReport: () => (report ??= base.fetchReport()),
    async readIssuePage(url) {
      // One page a second: the repair reads a few hundred pages of one site in a run.
      await new Promise((r) => setTimeout(r, 1000));
      return fetchChittorgarhDetailHtml(url);
    },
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
    async refreshFreshOfsFromOwnReport(ipoId, expectedOld, next, opts) {
      if (!writer.refreshFreshOfsFromOwnReport) throw new Error('ipoDetailsWriter.refreshFreshOfsFromOwnReport is not implemented - fresh/OFS refresh cannot write');
      return opts ? writer.refreshFreshOfsFromOwnReport(ipoId, expectedOld, next, opts) : writer.refreshFreshOfsFromOwnReport(ipoId, expectedOld, next);
    },
    async blankOwnPair(pair) {
      return base.blankOwnPair(pair);
    },
    async recordOwnSplitChange(ipoId, fieldName, stored, report) {
      await conflicts.upsertConflict({
        ipoId, tableName: 'ipo_details', rowKey: '', fieldName, source1: 'CHITTORGARH', value1: stored, source2: 'CHITTORGARH', value2: report,
        resolvedSource: 'CHITTORGARH', resolutionReason: 'SOURCE_CHANGED_OWN_VALUE', severity: 'INFO',
      });
    },
  };
}
