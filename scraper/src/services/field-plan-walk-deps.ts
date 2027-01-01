/**
 * PASS 3's dependency builder — the one door the field-plan walk goes through.
 *
 * Separate from `field-plan-walk.ts` for the same reason
 * `filing-persist-deps.ts` is separate from `filing-persister.ts`: the walk
 * itself is pure scheduling and bookkeeping, fully testable with stubs, and
 * nothing in it should reach for a database handle or a Redis client.
 *
 * WHY THE ORCHESTRATOR IS CONSTRUCTED HERE AND NOT PER IPO. Item 1's
 * consolidated writer opens repositories; rebuilding it per IPO in the cycle
 * loop would be pure waste, and a SECOND Redis client is exactly what
 * `buildFilingPersistDeps` was careful not to open (F-101). PASS 3 builds it
 * once per cycle and hands the same instance to every IPO's walk.
 *
 * THE GAP THIS FILE USED TO DECLARE, AND WHAT CLOSES IT (stage 2, ruling 33).
 * `buildFieldPlanWalkFetchers()` used to return an EMPTY registry — a
 * deliberate, declared gap, because the walk asks a source for ONE field of
 * ONE row while every scraper orchestrator is built the other way round
 * (fetch a whole IPO/document, hand it to the consolidated writer). This
 * slice adds the three adapters today's staging plan actually needs — DOC,
 * BSE, CHITTORGARH — each a THIN caller over the existing whole-source entry
 * point (`buildDocFetcher` reads `field_sources` provenance the filing
 * persister already wrote, never re-reading a PDF — OD-33; `buildBseFetcher`
 * / `buildChittorgarhFetcher` call `fetchBSEBoard`/`fetchBSEDetail` and
 * `scrapeChittorgarhIPOs` — the SAME functions `scrapeBSEViaAPI` and the
 * Chittorgarh orchestrator use — at most once per cycle via a per-cycle memo,
 * ruling 33). NSE joined later (#705/#759). INVESTORGAIN_GMP's adapter
 * (`field-plan-walk-investorgain-gmp-fetcher.ts`) was RETIRED under OD-100
 * (#1022): `gmp_records.gmp` is job-owned (the GMP job, section 2.1) and no
 * longer gets a manifest row at all, so the walk never asks for it — see
 * `buildFieldPlanWalkFetchers`'s own doc comment for what an unregistered
 * source means for a plan row ranking it.
 *
 * F1's fix in `field-plan-walk.ts` (see that file's `sawTransientFailure`
 * comment) means an UNREGISTERED source no longer risks the EXHAUSTED
 * data-destruction this comment used to describe for an EMPTY registry — a
 * missing adapter classifies TRANSIENT and the field stays PENDING on
 * backoff. `fieldPlanWalkHasFetchers()` below still gates PASS 3's entry in
 * `document-cycle.ts` (the `else if (!fieldPlanWalkHasFetchers())` arm): with
 * SOME adapters registered it is a much smaller "don't churn every field for
 * work no source is registered to do" guard, not a data-destruction guard —
 * see that call site's own comment. The guard is held by
 * `tests/unit/services/document-cycle-pass3-guard.test.ts`.
 */

import { makeNamedPageCheck, makePageJudge } from './page-link-gate.js';
import { db, getRedisClient } from '@ipodhan/shared';
import {
  IPORepository,
  FieldSourcesRepository,
  DataConflictsRepository,
  DocumentRepository,
} from '@ipodhan/shared';
import { FieldSourceOverridesRepository } from '@ipodhan/shared/repositories/field-source-overrides-repository';
import { columnToCamelCase } from '@ipodhan/shared/utils/duplicate-ipo-merge';
import { and, eq, sql } from 'drizzle-orm';
import { dataConflicts, documentFieldReceipts } from '@ipodhan/shared/db/schema';
import type { FieldEvidence } from '@ipodhan/shared/write-path';
import type { DocAdminListing } from './field-plan-walk.js';
import { makeChildColumnCounter } from './field-plan-walk-child-rows-reader.js';
import { makeStoredValueReader, makeColumnValuesRead, makeStoredDocumentsRead, columnProvenance, STORED_VALUE_TABLES } from './field-plan-walk-stored-values.js';
import { FieldExtractionFailuresRepository, findSourceKeysForIpo } from '@ipodhan/shared/repositories';
import { fetchNSEIPODetailPayload } from '../scrapers/nse-api-client.js';
import { protectionTableName } from '@ipodhan/shared/services/field-hold';
import { applyExchangeOverride } from '@ipodhan/shared/services/exchange-override';
import { buildExchangeOverrideHook, composeHeldFieldHooks } from './exchange-override-hook.js';
import { invalidateIPOCaches } from './cache-invalidator.js';
import { sendOwnerAlert } from './owner-notify.js';
import { redisClaims } from './live-slot-miss-monitor.js';
import * as schema from '@ipodhan/shared/db/schema';
import { createConsolidationOrchestrator, buildConsolidationDeps } from './consolidation-factory.js';
import type { FieldFetcher, FieldPlanWalkDeps, FieldPlanWalkOrchestrator } from './field-plan-walk.js';
import { fieldPlanWriterCapability } from './field-plan-walk.js';
import { findSupersessorForReopenedRow } from './plan-supersession.js';
import type { Witness } from './witness-verdict.js';
import { carryNotListedWitnesses } from './listing-existence-witness.js';
import { loadFieldManifest } from '../config/field-manifest-loader.js';
import { loadValidationRules } from '../config/validation-rules-loader.js';
import { createHash } from 'node:crypto';
import {
  buildFieldPlanIpoGapKeys,
  DATE_RULE_INPUT_KEYS,
  type FieldPlanGapKeySource,
  type GapKeyDocument,
  type GapKeyProvenance,
  type GapKeyOverride,
} from './field-plan-gap-keys.js';
import {
  buildDocFetcher,
  docTypeFamily,
  DOC_CHILD_ROWS_TABLES,
  DOC_READABLE_TABLES,
  type DocFetcherDeps,
} from './field-plan-walk-doc-fetcher.js';
import { buildDocFetcherChangeReask } from './extractor-version-floors.js';
import { logger } from '../utils/logger.js';
import { buildBseFetcher, BseFieldFetcherState, BSE_SERVEABLE_FIELDS } from './field-plan-walk-bse-fetcher.js';
import { buildNseFetcher, NseFieldFetcherState, NSE_SERVEABLE_FIELDS } from './field-plan-walk-nse-fetcher.js';
import {
  buildChittorgarhFetcher,
  ChittorgarhFieldFetcherState,
  CHITTORGARH_SERVEABLE_FIELDS,
} from './field-plan-walk-chittorgarh-fetcher.js';

/**
 * Review round 1, m1: `ipo_details` has no shared repository class —
 * `filing-persist-deps.ts`'s `makeIpoDetailsWriter` comment says so verbatim
 * ("ipo_details has no repository - this is the single write path for it").
 * This is the READ-side equivalent, same direct-query convention, so the
 * walk's DOC fetcher can answer for `ipo_details` fields instead of treating
 * every one of them as unreadable.
 */
function makeIpoDetailsReader(): DocFetcherDeps['ipoDetailsReader'] {
  return {
    async findByIpoId(ipoId: string) {
      const rows = await db
        .select()
        .from(schema.ipoDetails)
        .where(eq(schema.ipoDetails.ipoId, ipoId))
        .limit(1);
      return (rows[0] as unknown as Record<string, unknown>) ?? null;
    },
  };
}

/**
 * Item 1's consolidated writer, the SAME entry points every other write path
 * uses. The walk is a new CALLER above it, never a second write path.
 */
export function buildFieldPlanWalkOrchestrator(
  redis: ReturnType<typeof getRedisClient> = getRedisClient()
): FieldPlanWalkOrchestrator {
  const ipoRepository = new IPORepository(db, redis);
  // #1370 (OD-21, spec §5.3): the factory supplies the failures repository the validation gate needs.
  return createConsolidationOrchestrator(
    ipoRepository,
    buildConsolidationDeps(db, redis),
    redis
  ) as unknown as FieldPlanWalkOrchestrator;
}

/**
 * S3b-2: the default `trackWitnessVerdict` — the SAME `FieldSourcesRepository.trackFieldUpdate`
 * every other write path calls (field-sources-repository.ts), never a second writer. A fresh
 * `FieldSourcesRepository` here (rather than threading `buildFieldPlanWalkOrchestrator`'s own
 * instance out) matches this file's existing per-builder-function construction style (each
 * `build*` function opens its own repositories against the SAME `db`/`redis` singletons passed
 * in — no new Redis client, no new pool).
 */
export function buildFieldPlanWalkWitnessVerdictWriter(
  redis: ReturnType<typeof getRedisClient> = getRedisClient()
): (input: {
  ipoId: string;
  tableName: string;
  rowKey: string;
  fieldName: string;
  source: string;
  witnesses: Witness[];
  verdict: string;
}) => Promise<unknown> {
  const fieldSources = new FieldSourcesRepository(db, redis);
  return async (input) => {
    let witnesses: Witness[] = input.witnesses;
    if (input.tableName === 'ipos' && input.fieldName === 'listingDate') {
      const existing = await fieldSources.readWitnesses(input.ipoId, input.tableName, input.fieldName, input.rowKey);
      witnesses = carryNotListedWitnesses(existing, witnesses) as Witness[];
      // OD-399: an exchange that only agreed with another source's listing date is credited on the plan row,
      // but the value's recorded source and time stay as they are (OD-73).
      const held = await fieldSources.findByField(input.ipoId, input.tableName, input.fieldName, input.rowKey);
      if (held && held.source !== input.source) {
        return fieldSources.updateWitnessesOnly({
          ipoId: input.ipoId,
          tableName: input.tableName,
          rowKey: input.rowKey,
          fieldName: input.fieldName,
          merge: () => ({ witnesses, verdict: input.verdict }),
        });
      }
    }
    return fieldSources.trackFieldUpdate({
      ipoId: input.ipoId,
      tableName: input.tableName,
      rowKey: input.rowKey,
      fieldName: input.fieldName,
      source: input.source as never,
      witnesses,
      verdict: input.verdict,
    });
  };
}

/** `${tableName}.${fieldName}` -> the manifest entry, built once and reused by every lookup below. */
export function manifestFieldEntry(tableName: string, fieldName: string) {
  const manifest = loadFieldManifest();
  return manifest.fields[`${tableName}.${fieldName}`];
}

/**
 * One fetcher per rank-eligible source, keyed exactly as the manifest names
 * the source (`NSE`, `BSE`, `CHITTORGARH`, …).
 *
 * Stage 2 wired DOC, BSE and CHITTORGARH — the three sources every field in
 * that stage's staging plan actually ranked (`ipos.issue_size`,
 * `ipo_details.fresh_issue`/`.ofs_issue`/`.min_investment`,
 * `financial_statements.revenue`); NSE joined later (#705/#759). A field
 * ranking a source with no adapter still answers `NO_FETCHER_REGISTERED`
 * (`field-plan-walk.ts`'s `!fetcher` branch), which is TRANSIENT (F1), not
 * terminal: those rows stay PENDING on backoff until an adapter lands.
 * INVESTORGAIN_GMP had an adapter (stage 2 item 6) and was RETIRED under
 * OD-100 (#1022): `gmp_records.gmp` no longer gets a manifest row at all, so
 * no fetcher is registered for this source key any more.
 *
 * Called once per cycle (`buildFieldPlanWalkOrchestrator`'s own doc comment:
 * "PASS 3 builds it once per cycle") — the per-source memo state
 * (`BseFieldFetcherState`, `ChittorgarhFieldFetcherState`) is constructed
 * HERE, once, and closed over by the returned fetcher functions, so a
 * whole-source fetch (ruling 33) happens at most once across every IPO's
 * walk in this wake, never once per field or once per IPO.
 */
/**
 * #1498 (OD-171): `table.field` -> the document types the DOC rank reads for it -- the family of the
 * manifest entry's document type, the same family the DOC fetcher judges a record by. A field with
 * no document type is left out, so a record for it re-opens nothing (fail closed).
 */
export function buildFieldPlanReceiptDocTypes(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [fieldKey, entry] of Object.entries(loadFieldManifest().fields)) {
    const documentType = (entry as { documentType?: string }).documentType;
    if (documentType) out[fieldKey] = [...docTypeFamily(documentType)];
  }
  return out;
}

export function buildFieldPlanWalkFetchers(
  redis: ReturnType<typeof getRedisClient> = getRedisClient()
): Record<string, FieldFetcher> {
  const ipoRepository = new IPORepository(db, redis);
  const fieldSources = new FieldSourcesRepository(db, redis);
  const documentRepository = new DocumentRepository(db, redis);

  const isCapable = (sourceKey: 'DOC' | 'NSE' | 'BSE' | 'CHITTORGARH') => (tableName: string, fieldName: string) => {
    const entry = manifestFieldEntry(tableName, fieldName);
    return entry?.capability?.[sourceKey]?.capable === true;
  };

  const docFetcher = buildDocFetcher({
    fieldSources,
    ipoRepository,
    documentRepository,
    manifestDocumentType: (tableName, fieldName) => manifestFieldEntry(tableName, fieldName)?.documentType,
    isDocCapable: isCapable('DOC'),
    ipoDetailsReader: makeIpoDetailsReader(),
    // Item 6 (OD-91): per-document receipts, probed (a DB before 0060 has none).
    receiptReader: async (ipoId: string) => {
      const { loadSupersessionInputs } = await import('./plan-supersession.js');
      const { db } = await import('@ipodhan/shared');
      return (await loadSupersessionInputs(db as never, ipoId)).receipts;
    },
    // Item 38: IPO-level child-table answers (stored rows + the open stated-absence failures).
    // Item 41 (OD-97, OD-161(b)): the receipt's own mark decides whether a different value may replace.
    receiptMarkReader: makeReceiptMarkReader(),
    // D36: the quote and page the filing writer recorded with the value.
    receiptProofReader: makeReceiptProofReader(),
    // F-240 round 2 (B8): the version each document was last read at, for the re-read floor.
    recordedVersionReader: makeRecordedVersionReader(),
    childColumnCounter: makeChildColumnCounter(db),
    openFailuresReader: (ipoId: string) => new FieldExtractionFailuresRepository(db, redis).findUnresolvedForIPO(ipoId),
  });

  const bseState = new BseFieldFetcherState();
  const bseFetcher = buildBseFetcher({ ipoRepository, isBseCapable: isCapable('BSE') }, bseState);
  const nseState = new NseFieldFetcherState();
  const nseFetcher = buildNseFetcher(
    {
      ipoRepository,
      isNseCapable: isCapable('NSE'),
      // #1486: an IPO off NSE's boards is read from /api/ipo-detail by its ACTIVE NSE_ISSUE key (OD-85).
      nseIssueKeys: async (ipoId: string) =>
        (await findSourceKeysForIpo(db as never, ipoId))
          .filter((k) => k.source === 'NSE' && k.keyType === 'NSE_ISSUE' && k.state === 'ACTIVE')
          .map((k) => k.keyValue),
      fetchNseDetail: fetchNSEIPODetailPayload,
    },
    nseState
  );

  const chittorgarhState = new ChittorgarhFieldFetcherState();
  const chittorgarhFetcher = buildChittorgarhFetcher(
    { ipoRepository, isChittorgarhCapable: isCapable('CHITTORGARH'), judgePage: makePageJudge(db as never), checkNamedPage: makeNamedPageCheck(db as never) },
    chittorgarhState
  );

  return {
    // #705/#759: 57 manifest fields rank NSE, including the six E-1 fields
    // only the exchange may state. Without this entry every one of them
    // answered NO_FETCHER_REGISTERED on every wake.
    NSE: nseFetcher,
    DOC: docFetcher,
    BSE: bseFetcher,
    CHITTORGARH: chittorgarhFetcher,
    // INVESTORGAIN_GMP retired under OD-100 (#1022): gmp_records.gmp is
    // job-owned and carries no manifest row, so no fetcher is registered here.
  };
}

/**
 * Whether PASS 3 has anything it can actually ask. `false` means the walk
 * would mark every field EXHAUSTED without a single source being consulted —
 * which is worse than not running, because EXHAUSTED is terminal.
 */
export function fieldPlanWalkHasFetchers(
  fetchers: Record<string, FieldFetcher> = buildFieldPlanWalkFetchers()
): boolean {
  return Object.keys(fetchers).length > 0;
}

/**
 * #884: the fetcher-coverage part of the gap key — which sources have a
 * fetcher, which fields each exchange/aggregator adapter maps, which tables
 * DOC can read. A new mapping is a code change with no manifest edit, and it
 * must reopen the NO_MAPPING / NO_FETCHER / COLUMN_READ_NOT_IMPLEMENTED rows
 * it fixes.
 */
export function fieldPlanCoverageFingerprint(fetchers: Record<string, FieldFetcher>): string {
  const coverage = [
    `fetchers=${Object.keys(fetchers).sort().join(',')}`,
    `BSE=${[...BSE_SERVEABLE_FIELDS].sort().join(',')}`,
    `NSE=${[...NSE_SERVEABLE_FIELDS.keys()].sort().join(',')}`,
    `CHITTORGARH=${[...CHITTORGARH_SERVEABLE_FIELDS].sort().join(',')}`,
    `DOC=${[...DOC_READABLE_TABLES].sort().join(',')}`,
    `DOCROWS=${[...DOC_CHILD_ROWS_TABLES].sort().join(',')}`,
    `STORED=${[...STORED_VALUE_TABLES].sort().join(',')}`,
  ].join('|');
  return createHash('sha256').update(coverage).digest('hex').slice(0, 12);
}

/**
 * `table.field` (the manifest's own key shape) -> camelCase field name
 * `field_sources.field_name` actually stores — same conversion the DOC
 * fetcher's provenance read uses (its own doc comment: "field_sources.field_name
 * is camelCase ... not the snake_case column name").
 */
function splitFieldKey(fieldKey: string): { tableName: string; fieldName: string } {
  const dot = fieldKey.indexOf('.');
  return { tableName: fieldKey.slice(0, dot), fieldName: fieldKey.slice(dot + 1) };
}

/**
 * #884 review round 2: the live gap-key source, built once per cycle. Per IPO
 * it reads that IPO's documents (the same `DocumentRepository.findByIPO` the
 * DOC fetcher reads) and derives per-field keys from the field's own manifest
 * entry (`buildFieldPlanIpoGapKeys`). Extractor version passed in so this
 * module does not load the extractor.
 *
 * Round 3: also reads, per field, this IPO's `field_sources` provenance row
 * (`FieldSourcesRepository.findByField` — the SAME read the DOC fetcher
 * already does, cached, never a second write or a re-scrape, OD-33/OD-6) and
 * this field's active `field_source_overrides` row
 * (`FieldSourceOverridesRepository.listActiveFor` — the SAME table layer 2
 * of the resolver reads; ipo-scoped beats global, matching the resolver's own
 * precedence in `field-source-policy.ts`). Both are folded into the gap key
 * so a config-gap row reopens when either changes, not only when the
 * manifest, fetcher coverage or extractor version does.
 */
export function buildFieldPlanGapKeySource(params: {
  fetchers: Record<string, FieldFetcher>;
  extractorVersion: string;
  redis?: ReturnType<typeof getRedisClient>;
}): FieldPlanGapKeySource {
  const coverageFingerprint = fieldPlanCoverageFingerprint(params.fetchers);
  const manifestFields = loadFieldManifest().fields;
  const fieldKeys = Object.keys(manifestFields);
  const redis = params.redis ?? getRedisClient();
  const documentRepository = new DocumentRepository(db, redis);
  const fieldSourcesRepository = new FieldSourcesRepository(db, redis);
  const overridesRepository = new FieldSourceOverridesRepository({ db: db });
  // #1379: the loaded validation rules' fingerprint, part of a FAILED_VALIDATION row's key, so a
  // corrected rule reopens it. Read once per cycle (the consolidator reads the rules once per process).
  // Unreadable: a stable `unknown` part, never a throw that would disable every gap key for the walk.
  let validationRulesFingerprint: string;
  try {
    validationRulesFingerprint = createHash('sha256').update(JSON.stringify(loadValidationRules())).digest('hex').slice(0, 12);
  } catch {
    validationRulesFingerprint = 'unknown';
  }
  return {
    async forIpo(ipoId: string) {
      const documents = (await documentRepository.findByIPO(ipoId)) as unknown as GapKeyDocument[];
      // #1379: the IPO's stage (OD-56 "once per STAGE CHANGE") -- part of a FAILED_VALIDATION row's key.
      const [stageRow] = await db
        .select({
          status: schema.ipos.status,
          openDate: schema.ipos.openDate,
          closeDate: schema.ipos.closeDate,
          allotmentDate: schema.ipos.allotmentDate,
          listingDate: schema.ipos.listingDate,
        })
        .from(schema.ipos)
        .where(eq(schema.ipos.id, ipoId))
        .limit(1);

      const provenanceByField: Record<string, GapKeyProvenance | null> = {};
      const overrideByField: Record<string, GapKeyOverride | null> = {};
      await Promise.all(
        fieldKeys.map(async (fieldKey) => {
          const { tableName, fieldName } = splitFieldKey(fieldKey);
          const camelFieldName = columnToCamelCase(fieldName);

          const [provenance, activeOverrides] = await Promise.all([
            fieldSourcesRepository.findByField(ipoId, tableName, camelFieldName, ''),
            overridesRepository.listActiveFor(tableName, fieldName),
          ]);

          provenanceByField[fieldKey] = provenance
            ? { source: provenance.source, documentId: (provenance.dataLineage as { documentId?: string } | null)?.documentId ?? null }
            : null;

          // Same precedence as the resolver (`field-source-policy.ts`
          // `resolveFieldSourcePolicyAsync`): an ipo-scoped row beats a
          // global one; newest `setAt` (the repository's own DESC order)
          // breaks ties among rows of the same scope.
          const matching = activeOverrides.filter((row) => row.ipoId === null || row.ipoId === ipoId);
          const winner = matching.find((row) => row.ipoId !== null) ?? matching[0];
          overrideByField[fieldKey] = winner ? { id: winner.id } : null;
        })
      );

      return buildFieldPlanIpoGapKeys({
        manifestFields: manifestFields as never,
        coverageFingerprint,
        extractorVersion: params.extractorVersion,
        documents,
        provenanceByField,
        overrideByField,
        writerCapability: fieldPlanWriterCapability,
        stage: stageRow?.status ?? null,
        validationRulesFingerprint,
        // #1379 round 2: the stored inputs of the date rules (a date-refused row is judged against them).
        storedDateInputs: stageRow
          ? Object.fromEntries(
              DATE_RULE_INPUT_KEYS.map((k) => {
                const v = (stageRow as Record<string, unknown>)[k];
                return [k, v == null ? null : v instanceof Date ? v.toISOString() : String(v)];
              })
            )
          : null,
      });
    },
  };
}

/**
 * #968 fix round 1 (OD-91, OD-95): the two deps the walk needs to END an override
 * reopen correctly -- the OD-91 supersession check for the one reopened row (the
 * shared rule via plan-supersession.ts, never a copy), and the admin conflicts
 * list writer (the SAME DataConflictsRepository.upsertConflict every writer uses).
 */
/**
 * §2.7 + the §2.4 clarification ("'skip' ... means 'never WRITE', not 'never read'"), §9.2 items 9
 * and 19: the walk's admin-hold deps.
 *
 * `protectionFilter` reads the SAME `field_protection_metadata` row the admin write path stores
 * (`writeAdminFieldValue`: table name via `protectionTableName`, so a row-keyed hold is
 * `<table>:<rowKey>`; field name camelCase), so the walk asks a held field's sources but never
 * writes it. The writers' own in-transaction hold (`field-hold.ts`, #1273) stays the backstop for
 * a hold saved mid-cycle.
 *
 * `trackHeldFieldWitnesses` refreshes ONLY witnesses + verdict on the field's existing
 * field_sources row (`FieldSourcesRepository.updateWitnessesOnly`): never an insert, never the
 * ADMIN row's attribution.
 */
export function buildFieldPlanWalkHoldDeps(
  redis: ReturnType<typeof getRedisClient> = getRedisClient()
): Pick<FieldPlanWalkDeps, 'protectionFilter' | 'trackHeldFieldWitnesses' | 'onHeldFieldAnswers'> {
  const fieldSources = new FieldSourcesRepository(db, redis);
  // OD-106/OD-117: a newer, different NSE/BSE answer on an E-1 field replaces the admin value,
  // releases the hold and alerts (exchange-override-hook.ts).
  const onHeldFieldAnswersOd106 = buildExchangeOverrideHook({
    apply: (input) => applyExchangeOverride(db as never, input),
    send: sendOwnerAlert,
    ...redisClaims(redis as never),
    invalidateCaches: (ipoId, slug, field) => invalidateIPOCaches(redis as never, ipoId, slug, field),
  });
  const fpm = schema.fieldProtectionMetadata;
  return {
    protectionFilter: async (ipoId, tableName, fieldName, rowKey = '') => {
      const rows = await (db as any)
        .select({ id: fpm.id })
        .from(fpm)
        .where(
          and(
            eq(fpm.ipoId, ipoId),
            eq(fpm.tableName, protectionTableName(tableName, rowKey)),
            eq(fpm.fieldName, columnToCamelCase(fieldName)),
            eq(fpm.isProtected, true)
          )
        )
        .limit(1);
      return rows.length > 0;
    },
    trackHeldFieldWitnesses: (input) =>
      fieldSources.updateWitnessesOnly({
        ipoId: input.ipoId,
        tableName: input.tableName,
        rowKey: input.rowKey,
        fieldName: input.fieldName,
        merge:
          input.tableName === 'ipos' && input.fieldName === 'listingDate'
            ? (existing) => {
                const next = input.merge(existing);
                return next === null ? next : { ...next, witnesses: carryNotListedWitnesses(existing, next.witnesses) as Witness[] };
              }
            : input.merge,
      }),
    // §9.2 item 9 (a newer document disagreeing becomes a queue suggestion) and OD-106/OD-141 (the
    // top-ranked stating exchange's newer value replaces the admin value) share the held-field seam.
    // The exchange hook runs first; when it released the hold, item 9 has nothing left to suggest.
    onHeldFieldAnswers: composeHeldFieldHooks(onHeldFieldAnswersOd106, async (ipoId, tableName, rowKey, fieldName) => {
      const { recordNewerDocumentSuggestions } = await import('./newer-document-suggestions.js');
      const r = await recordNewerDocumentSuggestions(db as never, { ipoId, tableName, rowKey, fieldName });
      if (r.inserted > 0) {
        logger.info(
          { ipoId, table: tableName, rowKey, field: fieldName, inserted: r.inserted, ids: r.ids, equal: r.equal, duplicates: r.duplicates },
          'PASS 3: a newer document disagrees with an admin-held field; suggestion(s) added to the admin queue (§9.2 item 9)'
        );
      }
    }),
  };
}

export function buildFieldPlanWalkReopenDeps(
  redis: ReturnType<typeof getRedisClient> = getRedisClient()
): Pick<
  FieldPlanWalkDeps,
  'supersessionForReopened' | 'logAdminConflict' | 'listDocDifferenceForAdmin' | 'receiptDocTypes' | 'fetcherChange' | 'storedValueReader'
> {
  const conflicts = new DataConflictsRepository(db, redis);
  const fieldSources = new FieldSourcesRepository(db, redis);
  // OD-171 (E-fl-docread): every walk that takes these deps (the data job's PASS 3 AND the closed-IPO job) re-opens
  // a DOC-ranked row a newer document record answers. Without them the claim's receipt leg fails closed and a
  // LISTED IPO's re-read document is never asked again.
  const receiptDocTypes = buildFieldPlanReceiptDocTypes();
  return {
    // OD-311: every walk that takes these deps counts a value another writer already saved.
    storedValueReader: makeStoredValueReader({
      columnValues: makeColumnValuesRead(db),
      provenance: async (ipoId, tableName, camelFieldName) =>
        columnProvenance(await fieldSources.findByTable(ipoId, tableName), camelFieldName),
      documents: makeStoredDocumentsRead(db),
      manifestDocumentType: (tableName, fieldName) => manifestFieldEntry(tableName, fieldName)?.documentType,
    }),
    receiptDocTypes,
    fetcherChange: buildDocFetcherChangeReask(receiptDocTypes),
    supersessionForReopened: (ipoId, planRowId) => findSupersessorForReopenedRow(db as never, ipoId, planRowId),
    logAdminConflict: (input) => conflicts.upsertConflict(input as never),
    listDocDifferenceForAdmin: makeDocDifferenceListing(),
  };
}

/** Item 41 (OD-97): the mark of one receipt, `document_field_receipts.source_text` (null = unknown). */
export function makeReceiptMarkReader(database: Pick<typeof db, 'select'> = db): (documentId: string, tableName: string, rowKey: string, camelFieldName: string) => Promise<string | null> {
  return async (documentId, tableName, rowKey, camelFieldName) => {
    const rows = await database
      .select({ mark: documentFieldReceipts.sourceText })
      .from(documentFieldReceipts)
      .where(
        and(
          eq(documentFieldReceipts.documentId, documentId),
          eq(documentFieldReceipts.tableName, tableName),
          eq(documentFieldReceipts.rowKey, rowKey),
          eq(documentFieldReceipts.fieldName, camelFieldName)
        )
      )
      .limit(1);
    return rows[0]?.mark ?? null;
  };
}

/** D36: one receipt's value with its quote and page, or the quoted inputs of a calculated value. */
export function makeReceiptProofReader(database: Pick<typeof db, 'select'> = db): (documentId: string, tableName: string, rowKey: string, camelFieldName: string) => Promise<{ value: string | null; proof: FieldEvidence | null } | null> {
  return async (documentId, tableName, rowKey, camelFieldName) => {
    const [row] = await database
      .select({ value: documentFieldReceipts.value, quote: documentFieldReceipts.quote, page: documentFieldReceipts.page, derivedFrom: documentFieldReceipts.derivedFrom })
      .from(documentFieldReceipts)
      .where(
        and(
          eq(documentFieldReceipts.documentId, documentId),
          eq(documentFieldReceipts.tableName, tableName),
          eq(documentFieldReceipts.rowKey, rowKey),
          eq(documentFieldReceipts.fieldName, camelFieldName)
        )
      )
      .limit(1);
    if (!row) return null;
    const proof: FieldEvidence | null = row.derivedFrom
      ? { derivedFrom: row.derivedFrom.inputs, scale: row.derivedFrom.scale }
      : row.quote
        ? { quote: row.quote, page: row.page }
        : null;
    return { value: row.value, proof };
  };
}

/**
 * Item 41 (OD-161(b), OD-61, §9.4): a document-versus-stored-value difference in the admin queue -- the
 * same `data_conflicts` document-listing shape OD-166 uses (document_id + evidence.origin, never a
 * behaviour conflict), deduped by `suggestion_key` to ONE row per (IPO, field, document, outcome), never per cycle; the outcome is in the key so a KEPT listing never blocks a later FAILED_VALIDATION one.
 */
export function docDifferenceKey(row: Pick<DocAdminListing, 'ipoId' | 'tableName' | 'rowKey' | 'fieldName' | 'documentId' | 'outcome'>): string {
  return createHash('sha256')
    .update(`OD-161|${row.ipoId}|${row.tableName}|${row.rowKey}|${row.fieldName}|${row.documentId}|${row.outcome}`)
    .digest('hex');
}

/** The queue reads `documentType` (admin-queue-service documentFields), so the listing stores that key. */
export function docDifferenceEvidence(
  row: Pick<DocAdminListing, 'outcome' | 'documentType' | 'mark' | 'storedSource'> &
    Partial<Pick<DocAdminListing, 'failedCheck' | 'documentValue' | 'storedValue'>>
): Record<string, unknown> {
  if (row.outcome === 'FAILED_VALIDATION') {
    return {
      origin: 'OD161_DOCUMENT_VALUE_FAILED_VALIDATION',
      reasonCode: 'FAILED_VALIDATION',
      rule: 'OD-161',
      documentType: row.documentType,
      check: row.failedCheck ?? null,
      documentValue: row.documentValue ?? null,
      storedValue: row.storedValue ?? null,
      storedSource: row.storedSource,
    };
  }
  return {
    origin: row.outcome === 'REPLACED' ? 'OD161_DOCUMENT_REPLACED_WEBSITE_VALUE' : 'OD161_DOCUMENT_DIFFERENCE_KEPT',
    rule: 'OD-161',
    documentType: row.documentType,
    ocr: row.mark,
    storedSource: row.storedSource,
  };
}

/**
 * F-240 round 2: document id -> the extractor version that last read it, read exactly as item 45's
 * re-read selection reads it (`document-cycle.ts` loadRereadCandidates): `document_fetch_state` by
 * document id, else by IPO + document type. Read-only.
 */
export function makeRecordedVersionReader(database: Pick<typeof db, 'execute'> = db): (ipoId: string) => Promise<ReadonlyMap<string, string | null>> {
  return async (ipoId) => {
    const result = await database.execute(sql`
      SELECT d.id AS "documentId",
             COALESCE(
               (SELECT s.extractor_version FROM document_fetch_state s WHERE s.document_id = d.id LIMIT 1),
               (SELECT s.extractor_version FROM document_fetch_state s
                 WHERE s.ipo_id = d.ipo_id AND s.doc_type::text = d.type::text LIMIT 1)
             ) AS "recordedVersion"
        FROM documents d
       WHERE d.ipo_id = ${ipoId}`);
    const rows = ((result as unknown as { rows?: unknown[] }).rows ?? []) as Array<{ documentId: string; recordedVersion: string | null }>;
    return new Map(rows.map((r) => [String(r.documentId), r.recordedVersion ?? null]));
  };
}

export function makeDocDifferenceListing(): (row: DocAdminListing) => Promise<void> {
  return async (row) => {
    await db
      .insert(dataConflicts)
      .values({
        ipoId: row.ipoId,
        tableName: row.tableName,
        rowKey: row.rowKey,
        fieldName: row.fieldName,
        source1: row.storedSource as never,
        value1: row.storedValue,
        source2: 'DRHP',
        value2: row.documentValue,
        severity: 'INFO',
        resolutionReason: null,
        documentId: row.documentId,
        suggestionKey: docDifferenceKey(row),
        evidence: docDifferenceEvidence(row),
      })
      .onConflictDoNothing({ target: dataConflicts.suggestionKey });
  };
}
