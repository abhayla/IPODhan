/**
 * The ONE dependency builder for `persistFilingExtraction` (S-02).
 *
 * This used to be a private `buildDeps` inside `scraper/scripts/persist-filing.ts`,
 * which meant the only way to persist a filing was to run that CLI by hand. S-02
 * needs the same write door from inside the document cycle, and copying the
 * builder would have created a SECOND set of writers that could drift from the
 * CLI's (different protection filter, a missing risk-factor writer, a forgotten
 * `documents.filing_date` update) — the exact "two write doors" shape
 * `scraper-write-path.md` exists to prevent.
 *
 * So the builder moved here verbatim and the CLI imports it. There is one
 * builder, and both callers get the identical dependency set including the admin
 * field-protection filter.
 */

import { legsToBlank, sharesTimesPriceUnproven, type DiscountedSplitRead, type SplitLeg } from './discount-split-clear.js';
import logger from '../utils/logger.js';
import { hasUncheckedCorrigendum, heldByCorrigendum } from './unchecked-corrigendum.js';
import { shareFactSwitches } from './filing-share-facts.js';
import { ReservationRepository } from '../repositories/reservation-repository.js';
import { fetchChittorgarhDetailHtml } from '../scrapers/chittorgarh-detail-sector.js';
import { textFactSwitches } from './filing-text-facts.js';
import { STALE_RECEIPT_MARK } from './document-table-rank.js';
import { SellingShareholderRepository } from '../repositories/selling-shareholder-repository.js';
import { ShareholdingRepository } from '@ipodhan/shared/repositories/shareholding-repository';
import { filterPatchUnderHold, lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import {
  db,
  filterProtectedFields,
  IPORepository,
  FinancialStatementsRepository,
  IpoValuationRepository,
  PromotersRepository,
  IpoIntermediariesRepository,
  BrlmTrackRecordRepository,
  FinancialDataRepository,
  FieldSourcesRepository,
  IpoRiskFactorsRepository,
  DocumentRepository,
  DataConflictsRepository,
  getRedisClient,
} from '@ipodhan/shared';
import type { OwnPairToBlank, OwnPairBlanker } from './fresh-ofs-issue-size-guard.js';
import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { FieldExtractionFailuresRepository } from '@ipodhan/shared/repositories';
import { PeerCompanyRepository } from '../repositories/peer-company-repository.js';
import { createConsolidationOrchestrator, createTradingCalendar } from './consolidation-factory.js';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { liveRankOrderDeps } from './rank-order-live.js';
import { LISTING_SENTENCE_ORDER } from '../../config/listing-sentence-precedence.mjs';
import { rebuildIpoPlanInTx, type PlanManifest } from '@ipodhan/shared/services/plan-invalidating-rebuild';
import { loadFieldManifest } from '../config/field-manifest-loader.js';
import type {
  DocumentFilingDateWriter,
  FilingPersisterDeps,
  IpoDetailsWriter,
} from './filing-persister.js';

/** ipo_details has no repository - this is the single write path for it. */
/** OD-237 / OD-261: blanking the fill's own pair. One writer, two callers: the live fill and the repair script. */
type BlankDb = { execute(q: ReturnType<typeof sql>): Promise<{ rows: unknown[] }> };
type TxDb = { transaction<T>(fn: (tx: BlankDb) => Promise<T>): Promise<T> };

/**
 * Blanks ONE own pair atomically, under the same field-hold lock the sibling repair-lone-leg uses: re-reads the facts
 * under the lock, refuses a held, hidden, locked or ADMIN-owned pair, blanks both legs only if they still equal the
 * planned values, retires exactly the two own provenance rows (kept in field_sources_retired with the cause) and reopens
 * their plan rows so the next source is asked.
 */
export async function blankUnverifiedPair(
  database: TxDb, r: OwnPairToBlank
): Promise<'BLANKED' | 'HELD' | 'CHANGED'> {
  const why = r.verdict === 'NET_OF_RESERVED_PART'
    ? 'it leaves out the reserved (market maker) part and the full figure cannot be proven'
    : `the stored issue size (${r.issueSize ?? 'null'}, ${r.issueSizeSource ?? 'no provenance'}) cannot verify it`;
  const cause = `OD-237: stored fresh/OFS pair was written by the Chittorgarh report-82 fill and ${why} (${r.verdict}); blanked, the next source is asked.`;
  return database.transaction(async (tx) => {
    const ipoHold = (await lockAndReadFieldHolds(tx as never, [r.ipoId], 'ipos')).get(r.ipoId);
    const detailHold = (await lockAndReadFieldHolds(tx as never, [r.ipoId], protectionTableName('ipo_details', ''))).get(r.ipoId);
    if (!ipoHold || !detailHold) return 'HELD';
    if (ipoHold.hidden || ipoHold.writeBlocked || detailHold.hidden || detailHold.protectedFields.has('freshIssue') || detailHold.protectedFields.has('ofsIssue')) return 'HELD';
    const admin = await tx.execute(sql`
      SELECT 1 FROM field_sources WHERE ipo_id = ${r.ipoId}::uuid AND table_name = 'ipo_details' AND row_key = ''
         AND field_name IN ('freshIssue', 'ofsIssue') AND source = 'ADMIN'`);
    if ((admin.rows as unknown[]).length > 0) return 'HELD';
    const upd = await (tx as unknown as typeof db)
      .update(schema.ipoDetails)
      .set({ freshIssue: null, ofsIssue: null, updatedAt: sql`now()` })
      .where(and(eq(schema.ipoDetails.ipoId, r.ipoId), sql`fresh_issue::text = ${r.fresh}`, sql`ofs_issue::text = ${r.ofs}`))
      .returning({ ipoId: schema.ipoDetails.ipoId });
    if (upd.length === 0) return 'CHANGED';
    await tx.execute(sql`
      WITH gone AS (
        DELETE FROM field_sources
         WHERE ipo_id = ${r.ipoId}::uuid AND table_name = 'ipo_details' AND row_key = ''
           AND field_name IN ('freshIssue', 'ofsIssue') AND source = 'CHITTORGARH'
        RETURNING *)
      INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
      SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${cause} FROM gone g`);
    await tx.execute(sql`
      UPDATE ipo_field_plan SET state = 'PENDING', next_due_at = now(), reason_code = NULL, cause = ${cause}, updated_at = now()
       WHERE ipo_id = ${r.ipoId}::uuid AND table_name = 'ipo_details' AND row_key = ''
         AND field_name IN ('fresh_issue', 'ofs_issue') AND state <> 'PENDING'`);
    return 'BLANKED';
  });
}

const LEGS = [
  { column: 'freshIssue', sqlColumn: 'fresh_issue' },
  { column: 'ofsIssue', sqlColumn: 'ofs_issue' },
] as const;

/** E-discount-known-late: blanks amounts worked out as shares x price once a discount makes that wrong. */
export async function blankWorkedOutSplit(database: TxDb, input: DiscountedSplitRead): Promise<SplitLeg[]> {
  const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));
  const cleared: SplitLeg[] = [];
  await database.transaction(async (tx) => {
    const hold = (await lockAndReadFieldHolds(tx as never, [input.ipoId], protectionTableName('ipo_details', ''))).get(input.ipoId);
    if (!hold || hold.hidden || hold.writeBlocked) return;
    const [row] = (
      await tx.execute(sql`
        SELECT fresh_issue, ofs_issue, employee_discount, employee_shares_offered
          FROM ipo_details WHERE ipo_id = ${input.ipoId}::uuid LIMIT 1`)
    ).rows as unknown as Array<Record<string, unknown>>;
    if (!row) return;
    const discount = input.documentDiscount || (num(row.employee_discount) ?? input.documentDiscount);
    const portion = input.documentEmployeePortion || Number(row.employee_shares_offered ?? 0) > 0;
    if (!sharesTimesPriceUnproven(discount, portion)) return;
    const marks = (
      await tx.execute(sql`
        SELECT field_name FROM field_sources
         WHERE ipo_id = ${input.ipoId}::uuid AND table_name = 'ipo_details' AND row_key = ''
           AND field_name IN ('freshIssue', 'ofsIssue') AND source = 'DRHP' AND data_lineage->>'workedOut' = 'true'`)
    ).rows as unknown as Array<{ field_name: SplitLeg }>;
    const legs = legsToBlank(
      { freshIssue: num(row.fresh_issue), ofsIssue: num(row.ofs_issue) },
      new Set(marks.map((m) => m.field_name))
    );
    for (const { column, sqlColumn } of LEGS) {
      if (!legs.includes(column) || input.written.has(column) || hold.protectedFields.has(column)) continue;
      const [source] = (
        await tx.execute(sql`
          SELECT source FROM field_sources
           WHERE ipo_id = ${input.ipoId}::uuid AND table_name = 'ipo_details' AND row_key = '' AND field_name = ${column}
           LIMIT 1`)
      ).rows as unknown as Array<{ source: string | null }>;
      // A zero partner carries no mark of its own; an admin's is still kept.
      if (source?.source === 'ADMIN') continue;
      // A receipt recorded before this rule would let the field walk supply the blanked amount again.
      await tx.execute(sql`
        DELETE FROM document_field_receipts r USING documents d, ipo_details i
         WHERE r.document_id = d.id AND d.ipo_id = ${input.ipoId}::uuid AND i.ipo_id = d.ipo_id
           AND r.table_name = 'ipo_details' AND r.field_name = ${column}
           AND r.value ~ '^[0-9]+([.][0-9]+)?$' AND r.value::numeric = i.${sql.identifier(sqlColumn)}`);
      await (tx as unknown as typeof db)
        .update(schema.ipoDetails)
        .set({ [column]: null, updatedAt: sql`now()` })
        .where(eq(schema.ipoDetails.ipoId, input.ipoId));
      await tx.execute(sql`
        WITH gone AS (
          DELETE FROM field_sources
           WHERE ipo_id = ${input.ipoId}::uuid AND table_name = 'ipo_details' AND row_key = '' AND field_name = ${column}
          RETURNING *)
        INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
        SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g),
               'worked out as shares x price, which an employee discount does not allow' FROM gone g`);
      await tx.execute(sql`
        UPDATE ipo_field_plan SET state = 'PENDING', next_due_at = now(), reason_code = NULL,
               cause = 'shares x price amount blanked for an employee discount', updated_at = now()
         WHERE ipo_id = ${input.ipoId}::uuid AND table_name = 'ipo_details' AND row_key = ''
           AND field_name = ${sqlColumn} AND state = 'SUPPLIED'`);
      cleared.push(column);
    }
  });
  if (cleared.length > 0) logger.info({ ipoId: input.ipoId, cleared }, '[blankWorkedOutSplit] shares x price amounts blanked');
  return cleared;
}

export function makeIpoDetailsWriter(): IpoDetailsWriter & OwnPairBlanker {
  return {
    blankOwnFreshOfsPair: (pair) => blankUnverifiedPair(db as never, pair),
    blankWorkedOutSplit: (read) => blankWorkedOutSplit(db as never, read),
    async upsert(ipoId, values, opts) {
      // §9.2 item 19: the conflict-update never replaces an admin-held ipo_details field; the hold
      // is re-read under the ipos row lock inside this transaction (field-hold.ts).
      await db.transaction(async (tx) => {
        const { patch, hold } = await filterPatchUnderHold(tx as never, ipoId, 'ipo_details', values as Record<string, unknown>);
        if (hold?.hidden) return; // §9.2 item 23 (OD-151): a hidden IPO's ipo_details row is left as stored.
        await tx
          .insert(schema.ipoDetails)
          .values({ ipoId, ...values, updatedAt: new Date() } as never)
          .onConflictDoUpdate({
            target: schema.ipoDetails.ipoId,
            set: { ...patch, updatedAt: new Date() } as never,
          });
        // OD-166 (PR #1460 round 1): a listing tied to what was written joins THIS transaction,
        // with the columns the hold re-read let through, so a rolled-back write lists nothing.
        if (opts?.afterWriteInTx) await opts.afterWriteInTx(tx, patch as Record<string, unknown>);
      });
    },
    async insertIfMissing(ipoId, values) {
      const result = await db
        .insert(schema.ipoDetails)
        .values({ ipoId, ...values } as never)
        .onConflictDoNothing({ target: schema.ipoDetails.ipoId });
      return (result.rowCount ?? 0) > 0;
    },
    async fillFreshOfsIfNull(ipoId, values) {
      // NEVER an upsert, same reason as fillIssueTypeIfNull: the list-page value must not replace a filing's.
      // Fills a leg only while it is NULL. With ONE leg already stored (a filing read fresh but not OFS), the
      // missing leg is filled only when the stored leg AGREES with the report's same leg (0.5% of the report
      // total), so a pair never mixes two splits. Returns WHICH legs were written: provenance is per leg.
      return db.transaction(async (tx) => {
        const none = { fresh: false, ofs: false };
        const { dropped } = await filterPatchUnderHold(tx as never, ipoId, 'ipo_details', { ...values });
        if (dropped.length > 0) return none;
        const [row] = await tx
          .select({ f: schema.ipoDetails.freshIssue, o: schema.ipoDetails.ofsIssue })
          .from(schema.ipoDetails)
          .where(eq(schema.ipoDetails.ipoId, ipoId))
          .for('update');
        if (!row) return none;
        const f = Number(values.freshIssue);
        const o = Number(values.ofsIssue);
        const tol = 0.005 * (f + o);
        const agrees = (stored: string, reported: number) => Math.abs(Number(stored) - reported) <= tol;
        const fillFresh = row.f === null && (row.o === null || agrees(row.o, o));
        const fillOfs = row.o === null && (row.f === null || agrees(row.f, f));
        if (!fillFresh && !fillOfs) return none;
        await tx
          .update(schema.ipoDetails)
          .set({
            ...(fillFresh ? { freshIssue: values.freshIssue } : {}),
            ...(fillOfs ? { ofsIssue: values.ofsIssue } : {}),
            updatedAt: sql`now()`,
          })
          .where(eq(schema.ipoDetails.ipoId, ipoId));
        return { fresh: fillFresh, ofs: fillOfs };
      });
    },
    async refreshFreshOfsFromOwnReport(ipoId, expectedOld, next, opts) {
      // OD-180: Chittorgarh replaces ITS OWN earlier pair until the IPO lists. Compare-and-swap under the row lock:
      // writes only while the stored pair still equals the pair the job decided on, the status is still
      // refreshable and both legs still carry the fill's own provenance. filterPatchUnderHold files no notification.
      return db.transaction(async (tx) => {
        const no = (reason: string) => ({ wrote: false as const, reason });
        const { dropped } = await filterPatchUnderHold(tx as never, ipoId, 'ipo_details', { ...next }, { honourScraperLock: true });
        if (dropped.length > 0) return no('held');
        const [row] = await tx
          .select({ f: schema.ipoDetails.freshIssue, o: schema.ipoDetails.ofsIssue })
          .from(schema.ipoDetails)
          .where(eq(schema.ipoDetails.ipoId, ipoId))
          .for('update');
        if (!row || row.f === null || row.o === null) return no('no_pair');
        if (Number(row.f) !== Number(expectedOld.fresh) || Number(row.o) !== Number(expectedOld.ofs)) return no('pair_changed');
        const st = await tx.execute(sql`select status::text as status from ${schema.ipos} where id = ${ipoId} for update`);
        // anyStatus: the repair of a pair this fill stored net of the reserved part (OD-74), LISTED rows included.
        if (!opts?.anyStatus && !['UPCOMING', 'OPEN', 'CLOSED'].includes(String(st.rows[0]?.status))) return no('status');
        const own = await tx.execute(
          sql`select count(*)::int as n from ${schema.fieldSources}
              where ipo_id = ${ipoId} and table_name = 'ipo_details' and row_key = ''
                and field_name in ('freshIssue', 'ofsIssue') and source = 'CHITTORGARH'
                and data_lineage->>'method' = 'CHITTORGARH_REPORT_82'`
        );
        if (Number(own.rows[0]?.n) !== 2) return no('provenance');
        await tx
          .update(schema.ipoDetails)
          .set({ freshIssue: next.freshIssue, ofsIssue: next.ofsIssue, updatedAt: sql`now()` })
          .where(eq(schema.ipoDetails.ipoId, ipoId));
        return { wrote: true as const, old: { fresh: row.f, ofs: row.o } };
      });
    },
    async fillIssueTypeIfNull(ipoId, issueType) {
      // NEVER an upsert: an upsert would overwrite a filing-sourced value with a
      // list-page one, and NOTHING ON THIS PATH would stop it.
      //
      // CORRECTED by item 1 slice s7b. The #569 wording said the table has no
      // priority mechanism at all. As of s7b that is false in general — the
      // filing persister's `ipo_details` write goes through
      // `consolidatedUpsertChildRows`, which consults `FIELD_PRIORITY_MATRIX`,
      // where `issueType` now ranks CHITTORGARH below DRHP. But this method is
      // the OTHER door: the report-82 job calls it directly, so no consolidation
      // and no rank runs for its writes. The `isNull` predicate is still the
      // whole ordering argument HERE - remove it and a DRHP value is clobbered,
      // which is exactly what this method's mutation test asserts.
      // §9.2 item 19: an admin who cleared issueType (OD-121: delete = keep empty) holds it; the
      // isNull predicate alone would refill it, so the hold is re-read under the ipos row lock.
      return db.transaction(async (tx) => {
        const { dropped } = await filterPatchUnderHold(tx as never, ipoId, 'ipo_details', { issueType });
        if (dropped.length > 0) return false;
        const result = await tx
          .update(schema.ipoDetails)
          .set({ issueType: issueType as never, updatedAt: new Date() })
          .where(
            and(eq(schema.ipoDetails.ipoId, ipoId), isNull(schema.ipoDetails.issueType))
          );
        return (result.rowCount ?? 0) > 0;
      });
    },
  };
}

/**
 * `documents.filing_date` is an UPDATE on a row the discovery runner already
 * created — never an insert (see `DocumentFilingDateWriter`'s own doc comment).
 * F-245: with a document id the one row of that id, IPO and type is updated;
 * without one only the RHP row(s) by type (the price band ad's case).
 */
export function makeDocumentFilingDateWriter(
  documentRepository: DocumentRepository
): DocumentFilingDateWriter {
  return {
    async setFilingDate({ ipoId, docType, filingDate, documentId }) {
      if (documentId) return documentRepository.setFilingDateById(ipoId, documentId, docType, filingDate);
      if (docType !== 'RHP') return 0;
      return documentRepository.setFilingDateForRhp(ipoId, filingDate);
    },
  };
}

/**
 * Build the full dependency set for `persistFilingExtraction`.
 *
 * `redis` is a parameter rather than resolved here so a caller that already
 * holds a client (the document cycle does) does not open a second one.
 */
export function buildFilingPersistDeps(
  redis: ReturnType<typeof getRedisClient> = getRedisClient()
): FilingPersisterDeps {
  const ipoRepository = new IPORepository(db, redis);
  const fieldSources = new FieldSourcesRepository(db, redis);

  // F-101: item 1's consolidated child-row writer was built across thirty
  // slices and NEVER reached the application, because this builder — the ONE
  // door both the CLI and the document cycle go through — never set it. The
  // interface's `?` made that type-check. Constructed HERE, from the `redis`
  // this builder already holds, so there is still exactly one write path and
  // no second Redis client.
  // #1370 (OD-21, spec §5.3): built through the factory, sharing this builder's failures repository.
  const fieldExtractionFailures = new FieldExtractionFailuresRepository(db, redis);
  const childRowConsolidator = createConsolidationOrchestrator(
    ipoRepository,
    {
      fieldSourcesRepository: fieldSources,
      dataConflictsRepository: new DataConflictsRepository(db, redis),
      listingPerformanceRepository: new ListingPerformanceRepository(db, redis),
      fieldExtractionFailuresRepository: fieldExtractionFailures,
      // #1380 / F-220: the working-day rules need the holiday calendar.
      tradingHolidays: createTradingCalendar(db, redis),
    },
    redis
  );

  // Defence in depth, NOT the primary guard (that is the required type above).
  // Deliberately thrown here and not at scraper startup: a boot-time refusal
  // would stop the WHOLE production pipeline — subscriptions, listings —
  // over a filing-path wiring check. This fails exactly where the dependency is
  // needed, so a scraper that never persists a filing still runs.
  if (
    FEATURE_FLAGS.ENABLE_CHILD_TABLE_CONSOLIDATION &&
    typeof childRowConsolidator?.consolidatedUpsertChildRows !== 'function'
  ) {
    throw new Error(
      'buildFilingPersistDeps: ENABLE_CHILD_TABLE_CONSOLIDATION is ON but no ' +
        'childRowConsolidator.consolidatedUpsertChildRows is available — every ' +
        'child row would be written without per-field resolution or provenance ' +
        '(field_sources.row_key empty). Refusing to build a silently degraded ' +
        'dependency set.'
    );
  }

  return {
    ipoRepository,
    financialStatements: new FinancialStatementsRepository(db, redis),
    ipoValuation: new IpoValuationRepository(db, redis),
    promoters: new PromotersRepository(db, redis),
    intermediaries: new IpoIntermediariesRepository(db, redis),
    brlmTrackRecord: new BrlmTrackRecordRepository(db, redis),
    // OD-157: drops the provenance cache keys of the source records a replace retires.
    peerCompanies: new PeerCompanyRepository(db, redis),
    shareholding: new ShareholdingRepository(db, redis),
    // #545 (C): an attempted-but-empty promoters/peers section records its reason here (OD-62).
    fieldExtractionFailures,
    secondSiteFetch: fetchChittorgarhDetailHtml,
    financialData: new FinancialDataRepository(db, redis),
    fieldSources,
    ipoDetailsWriter: makeIpoDetailsWriter(),
    riskFactors: new IpoRiskFactorsRepository(db, redis),
    reservation: new ReservationRepository(db),
    shareFactSwitches: shareFactSwitches(),
    sellingShareholders: new SellingShareholderRepository(db),
    textFactSwitches: textFactSwitches(),
    documentFilingDateWriter: makeDocumentFilingDateWriter(new DocumentRepository(db, redis)),
    childRowConsolidator,
    rankOrderDeps: liveRankOrderDeps,
    ocrPrecedence: makeOcrPrecedenceReader(),
    listingPrecedence: makeListingPrecedenceReader(),
    documentFilingDates: makeDocumentFilingDatesReader(),
    planRebuildInTx: makePlanRebuilder(),
    // OD-166: a kept value the admin should look at goes to the admin queue (data_conflicts, §9.4),
    // one row per (document, field, value) ever, the suggestion_key dedupe every document listing uses.
    adminListing: {
      async listForAdmin(row, tx) {
        const exec = (tx ?? db) as typeof db;
        const suggestionKey = createHash('sha256')
          .update(`${row.rule}|${row.documentId}|${row.tableName}|${row.fieldName}|${row.value}`)
          .digest('hex');
        await exec
          .insert(schema.dataConflicts)
          .values({
            ipoId: row.ipoId,
            tableName: row.tableName,
            rowKey: '',
            fieldName: row.fieldName,
            source1: row.source,
            value1: row.value,
            source2: row.source,
            value2: row.value,
            severity: 'INFO',
            resolutionReason: null,
            documentId: row.documentId,
            suggestionKey,
            evidence: { origin: `${row.rule}_KEPT_FOR_REVIEW`, rule: row.rule, ...row.detail },
          })
          .onConflictDoNothing({ target: schema.dataConflicts.suggestionKey });
      },
    },
    fieldManifest: loadFieldManifest(),
    protectionFilter: (
      id: string,
      table: string,
      data: Record<string, unknown>,
      scraperName: string
    ) => filterProtectedFields(id, table, data, scraperName, db, redis),
    // #1420: the re-read answer clear (OD-153/158/160) runs its one transaction on the app database.
    rereadAnswerDb: db as never,
    rankRulesDb: db as never,
  };
}

/**
 * #1233 round 2 (section 2.8, section 9.2 item 18, OD-142): the plan rebuild for a document's board or
 * exchange claim, run INSIDE the `ipos` write transaction (`upsertIPO` option `inIposWriteTx`) through
 * THE rebuild the admin save uses. It takes the `ipos` row lock FOR NO KEY UPDATE first (the lock
 * `writeAdminFieldValue` and the plant take; re-taking it in the same transaction is a no-op) so the
 * rebuild never runs unlocked even if the write door changes. A throw rolls the board back.
 */
export function makePlanRebuilder(
  manifest: PlanManifest = loadFieldManifest() as unknown as PlanManifest,
  rebuild: typeof rebuildIpoPlanInTx = rebuildIpoPlanInTx
): NonNullable<import('./filing-persister.js').FilingPersisterDeps['planRebuildInTx']> {
  return async (txRaw, ipoId, before) => {
    const tx = txRaw as { execute: (q: unknown) => Promise<unknown> };
    await tx.execute(sql`SELECT 1 FROM ipos WHERE id = ${ipoId}::uuid FOR NO KEY UPDATE`);
    return rebuild(tx as never, ipoId, manifest, before as never);
  };
}

/**
 * #1233 round 2 (OD-129, OD-30): the documents the listing-sentence gate orders this one against.
 * Others = this IPO's active, COMPLETED documents of a listing-sentence type (the order in
 * scraper/config/listing-sentence-precedence.mjs), where a price band ad counts only when it named
 * the exchanges (a receipt for `ipos.listingExchanges` or `ipos.segment`, OD-129). `is_active IS NOT
 * FALSE` is the same filter the nightly check d_segment_document_board uses. Excludes this document.
 */
export function makeListingPrecedenceReader(
  database: Pick<typeof db, 'execute'> = db
): NonNullable<import('./filing-persister.js').FilingPersisterDeps['listingPrecedence']> {
  const rowsOf = (res: unknown) => ((res as { rows?: unknown[] }).rows ?? (res as unknown as unknown[])) as Array<Record<string, unknown>>;
  const types = Object.keys(LISTING_SENTENCE_ORDER);
  return {
    async listingDocuments(ipoId: string, documentId: string | null) {
      const self = documentId
        ? rowsOf(await database.execute(sql`SELECT filing_date::text AS filing_date FROM documents WHERE id = ${documentId}::uuid`))
        : [];
      const res = await database.execute(sql`
        SELECT d.id::text AS id, d.type::text AS doc_type, d.filing_date::text AS filing_date
          FROM documents d
         WHERE d.ipo_id = ${ipoId}::uuid
           AND d.is_active IS NOT FALSE
           AND d.extraction_status = 'COMPLETED'
           AND d.type::text IN (${sql.join(types.map((t) => sql`${t}`), sql`, `)})
           AND (${documentId}::uuid IS NULL OR d.id <> ${documentId}::uuid)
           AND (d.type::text <> 'PRICE_BAND_AD' OR EXISTS (
                 SELECT 1 FROM document_field_receipts r
                  WHERE r.document_id = d.id AND r.table_name = 'ipos' AND r.row_key = ''
                    AND r.field_name IN ('listingExchanges', 'segment') AND r.value IS NOT NULL))`);
      return {
        selfFilingDate: (self[0]?.filing_date as string | null | undefined) ?? null,
        others: rowsOf(res).map((r) => ({
          id: String(r.id),
          docType: String(r.doc_type),
          filingDate: (r.filing_date as string | null | undefined) ?? null,
        })),
      };
    },
  };
}

/**
 * OD-97: the reads the OCR-loses rule needs. A text read is a receipt one of this IPO's active
 * documents wrote with source_text 'TEXT'; it comes back WITH its document (type, filing_date,
 * sha256) so the persister ranks it against the OCR value's own document through the one
 * supersession rule. Receipts from before the mark existed (NULL) are unknown and never count.
 */
export function makeOcrPrecedenceReader(): NonNullable<import('./filing-persister.js').FilingPersisterDeps['ocrPrecedence']> {
  const rowsOf = (res: unknown) => ((res as { rows?: unknown[] }).rows ?? (res as unknown as unknown[])) as Array<Record<string, unknown>>;
  // A ratios row with receipts was read as the price band advert (nse-ratios-advert.ts): rank it as one.
  const asAdvert = sql.raw("CASE d.type::text WHEN 'RATIOS_BASIS_ISSUE_PRICE' THEN 'PRICE_BAND_AD' ELSE d.type::text END");
  return {
    async textReceipts(ipoId: string, tableName: string, fieldName: string) {
      const res = await db.execute(sql`
        SELECT r.value, d.id::text AS id, ${asAdvert} AS doc_type, d.filing_date::text AS filing_date, d.sha256
          FROM document_field_receipts r
          JOIN documents d ON d.id = r.document_id
         WHERE d.ipo_id = ${ipoId}::uuid
           AND d.is_active IS NOT FALSE
           AND r.table_name = ${tableName}
           AND r.row_key = ''
           AND r.field_name = ${fieldName}
           AND r.source_text = 'TEXT'
           AND r.value IS NOT NULL`);
      return rowsOf(res).map((r) => ({
        value: String(r.value),
        document: {
          id: String(r.id),
          docType: String(r.doc_type),
          filingDate: (r.filing_date as string | null) ?? null,
          sha256: (r.sha256 as string | null) ?? null,
        },
      }));
    },
    async tableReceipts(ipoId: string, tableName: string) {
      const res = await db.execute(sql`
        SELECT r.row_key, r.field_name, r.value, r.source_text, d.id::text AS id, ${asAdvert} AS doc_type, d.filing_date::text AS filing_date
          FROM document_field_receipts r
          JOIN documents d ON d.id = r.document_id
         WHERE d.ipo_id = ${ipoId}::uuid
           AND d.is_active IS NOT FALSE
           AND r.table_name = ${tableName}
           AND r.value IS NOT NULL`);
      return rowsOf(res).map((r) => ({
        rowKey: String(r.row_key ?? ''),
        fieldName: String(r.field_name),
        value: (r.value as string | null) ?? null,
        sourceText: (r.source_text as string | null) ?? null,
        document: { documentId: String(r.id), docType: String(r.doc_type), filingDate: (r.filing_date as string | null) ?? null },
      }));
    },
    corrigendumOnFile: (ipoId: string) => hasUncheckedCorrigendum(db, ipoId),
      heldByCorrigendum: (ipoId: string) => heldByCorrigendum(db, ipoId),
    async markReceiptsStale(documentId: string, tableName: string) {
      // The RHP is read before the advert inside one cycle, so a new mark queues the RHP again. An already
      // marked list changes nothing, so this cannot loop.
      await db.execute(sql`
        WITH marked AS (
          UPDATE document_field_receipts SET source_text = ${STALE_RECEIPT_MARK}
           WHERE document_id = ${documentId}::uuid AND table_name = ${tableName}
             AND source_text IS DISTINCT FROM ${STALE_RECEIPT_MARK}
          RETURNING 1)
        UPDATE document_fetch_state SET extractor_version = NULL
         WHERE doc_type = 'RHP'
           AND ipo_id = (SELECT ipo_id FROM documents WHERE id = ${documentId}::uuid)
           AND EXISTS (SELECT 1 FROM marked)`);
    },
    async finalDocumentRead(ipoId: string): Promise<boolean> {
      const res = await db.execute(sql`
        SELECT 1 FROM documents d
         WHERE d.ipo_id = ${ipoId}::uuid
           AND d.is_active IS NOT FALSE
           AND d.type::text IN ('RHP', 'PROSPECTUS')
           AND d.extraction_status = 'COMPLETED'
         LIMIT 1`);
      return rowsOf(res).length > 0;
    },
    async documentRef(documentId: string) {
      const res = await db.execute(sql`
        SELECT d.id::text AS id, ${asAdvert} AS doc_type, d.filing_date::text AS filing_date, d.sha256
          FROM documents d WHERE d.id = ${documentId}::uuid`);
      const [r] = rowsOf(res);
      return r
        ? { id: String(r.id), docType: String(r.doc_type), filingDate: (r.filing_date as string | null) ?? null, sha256: (r.sha256 as string | null) ?? null }
        : null;
    },
    async storedDetails(ipoId: string): Promise<Record<string, unknown> | null> {
      const [row] = await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, ipoId)).limit(1);
      return (row as Record<string, unknown> | undefined) ?? null;
    },
  };
}

/** E3 (OD-30): filing date by document id, any status, for the issuer-column tie between two same-type documents. */
export function makeDocumentFilingDatesReader(
  database: Pick<typeof db, 'execute'> = db
): NonNullable<import('./filing-persister.js').FilingPersisterDeps['documentFilingDates']> {
  return async (documentIds) => {
    const res = await database.execute(
      sql`SELECT id::text AS id, filing_date::text AS filing_date FROM documents WHERE id IN (${sql.join(documentIds.map((i) => sql`${i}::uuid`), sql`, `)})`
    );
    const rows = ((res as { rows?: unknown[] }).rows ?? (res as unknown as unknown[])) as Array<Record<string, unknown>>;
    return Object.fromEntries(rows.map((r) => [String(r.id), (r.filing_date as string | null | undefined) ?? null]));
  };
}
