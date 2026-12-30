/** OD-344: the live wiring of `linked-final-doc-backfill`, run by the 22:00 IST closed-job wake. */
import { sql } from 'drizzle-orm';
import { db, getRedisClient } from '@ipodhan/shared';
import { DocumentRepository, DocumentFetchStateRepository } from '@ipodhan/shared';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import logger from '../utils/logger.js';
import { DistributedLock } from '../utils/distributed-lock.js';
import { NetworkCounter } from '../utils/network-counter.js';
import { markCatchUpCadenceRan, readCatchUpCadenceLastRun } from '../scheduler/catch-up-cadence.js';
import { isClosedIpoJobDue } from '../scheduler/closed-ipo-job.js';
import { DocumentDiscoveryRunner, defaultFetcher } from './document-discovery-runner.js';
import { getStoreDir, hasStoredFile } from './document-store.js';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { TRADED_DAY_SQL } from './closed-ipo-removal.js';
import { LIVE_WINDOW_DAYS_AFTER_LISTING } from './document-state-machine.js';
import { FILING_EXTRACTION_LOCK_KEY, registerHeldLock, unregisterHeldLock, releaseHeldLocks } from './document-cycle.js';
import {
  EXTRACTOR_VERSION,
  FILING_EXTRACTION_LOCK_TTL_MS,
  buildAutoPersistDeps,
  processPendingFilings,
} from './filing-auto-persist.js';
import {
  LINKED_DOC_IPOS_PER_NIGHT,
  linkSource,
  markLinkedFetch,
  nightDeadline,
  runLinkedFinalDocBackfill,
  selectLinkedFinalDocs,
  type LinkedDocRow,
  type LinkedFinalDocDeps,
  type LinkedFinalDocSummary,
} from './linked-final-doc-backfill.js';
import { recordLinkedDocProgress } from './linked-final-doc-stall-monitor.js';

const CADENCE_KEY = 'linked-final-doc-backfill';
const CADENCE_TTL_MINUTES = 24 * 60;
/** A prospectus and, when it is stored beside it, one more pending filing of the same IPO. */
const READS_PER_IPO = 2;

export const LINKED_FINAL_DOCS_SQL = `
    SELECT i.id AS "ipoId", i.company_name AS "companyName", i.slug, i.symbol, i.segment, i.cin,
           i.open_date AS "openDate", i.close_date AS "closeDate", i.listing_date AS "listingDate",
           (i.postponed_at + interval '330 minutes')::date::text AS "postponedDay",
           ${TRADED_DAY_SQL} AS "tradedDay",
           d.id AS "documentId", d.type::text AS type, d.url, d.exchange::text AS exchange, d.sha256,
           d.extraction_status::text AS "extractionStatus", d.extraction_error AS "extractionError",
           d.retry_count AS "retryCount"
      FROM documents d
      JOIN ipos i ON i.id = d.ipo_id
     WHERE i.offering_type = 'IPO'
       AND i.hidden_at IS NULL
       AND i.status = 'LISTED'
       AND (i.listing_date IS NULL OR i.listing_date < CURRENT_DATE - ${LIVE_WINDOW_DAYS_AFTER_LISTING})
       AND d.type IN ('PROSPECTUS', 'RHP')
       AND d.is_active IS NOT FALSE
       AND NOT EXISTS (
         SELECT 1 FROM documents r
          WHERE r.ipo_id = i.id AND r.type IN ('PROSPECTUS', 'RHP') AND r.extracted_at IS NOT NULL)
`;

async function loadLinkedFinalDocRows(): Promise<LinkedDocRow[]> {
  const result = await db.execute(sql.raw(LINKED_FINAL_DOCS_SQL));
  return (result as unknown as { rows: LinkedDocRow[] }).rows;
}

/** Inputs of the floor check, over the same queue the nightly run takes from. */
export function linkedFinalDocStallDeps(now: Date) {
  const storeDir = getStoreDir();
  return {
    enabled: FEATURE_FLAGS.ENABLE_LINKED_DOC_FETCH,
    redis: getRedisClient(),
    now,
    countQueued: async () =>
      selectLinkedFinalDocs(await loadLinkedFinalDocRows(), {
        version: EXTRACTOR_VERSION,
        todayIst: istDayIso(now),
        hasFile: (row) => hasStoredFile(row.ipoId, row.type, storeDir, row.sha256),
      }).length,
  };
}

export function buildLinkedFinalDocDeps(startedAt: number): LinkedFinalDocDeps {
  const redis = getRedisClient();
  const lock = new DistributedLock(redis);
  const storeDir = getStoreDir();
  const documents = new DocumentRepository(db, redis);
  const runner = new DocumentDiscoveryRunner({
    fetcher: defaultFetcher,
    store: new DocumentFetchStateRepository(db, redis),
    documents,
    counter: new NetworkCounter(),
  });
  const persistDeps = buildAutoPersistDeps(redis);
  const currentRow = async (documentId: string) => {
    const result = await db.execute(
      sql`SELECT sha256, type::text AS type, extraction_status::text AS status FROM documents WHERE id = ${documentId}`
    );
    return (result as unknown as { rows: Array<{ sha256: string | null; type: string; status: string | null }> }).rows[0];
  };
  const onDisk = (ipoId: string, type: string, sha256: string | null) => hasStoredFile(ipoId, type, storeDir, sha256);

  return {
    version: EXTRACTOR_VERSION,
    now: Date.now,
    deadlineMs: nightDeadline(startedAt),
    cap: LINKED_DOC_IPOS_PER_NIGHT,
    hasFile: (row) => onDisk(row.ipoId, row.type, row.sha256),
    loadRows: loadLinkedFinalDocRows,
    acquireLock: async () => {
      const held = await lock.acquire(FILING_EXTRACTION_LOCK_KEY, { ttl: FILING_EXTRACTION_LOCK_TTL_MS });
      const token = held.acquired ? held.token : undefined;
      if (!token) return null;
      registerHeldLock(FILING_EXTRACTION_LOCK_KEY, token);
      return async () => {
        unregisterHeldLock(FILING_EXTRACTION_LOCK_KEY, token);
        try {
          await lock.release(FILING_EXTRACTION_LOCK_KEY, token);
        } catch (error) {
          logger.warn(
            { cause: error instanceof Error ? error.message : String(error) },
            'Linked final documents (OD-344): lock release failed (non-fatal)'
          );
        }
      };
    },
    fetch: async (_ipo, doc) => {
      const { attempts } = await runner.fetchLinkedDocument(
        {
          id: doc.ipoId,
          companyName: doc.companyName,
          symbol: doc.symbol,
          segment: doc.segment,
          stage: 'LISTED',
          cin: doc.cin,
          openDate: doc.openDate,
          closeDate: doc.closeDate,
          listingDate: doc.listingDate,
        },
        { url: doc.url, type: doc.type as 'RHP' | 'PROSPECTUS', source: linkSource(doc), title: doc.companyName }
      );
      const row = await currentRow(doc.documentId);
      const stored = !!row?.sha256 && onDisk(doc.ipoId, row.type, row.sha256);
      // Bytes kept under another document type leave this row with no file it can be read from.
      if (!stored && attempts.some((a) => a.outcome.startsWith('stored_as:'))) {
        attempts.push({ source: 'linked', http: 200, ms: 0, outcome: 'refused:stored_as_other_type', url: doc.url });
      }
      return { stored, attempts };
    },
    read: async (doc) => {
      persistDeps.spawnBudget = { remaining: READS_PER_IPO };
      persistDeps.skipAnchorPass = true;
      await processPendingFilings(
        { id: doc.ipoId, companyName: doc.companyName, slug: doc.slug, segment: doc.segment },
        persistDeps
      );
      return { status: (await currentRow(doc.documentId))?.status ?? null };
    },
    mark: async (doc, outcome) => {
      const error = markLinkedFetch(doc.extractionError, outcome, EXTRACTOR_VERSION);
      await db.execute(
        sql`UPDATE documents SET extraction_status = 'PENDING', extraction_error = ${error}, updated_at = ${new Date().toISOString()} WHERE id = ${doc.documentId}`
      );
      if (doc.slug) await persistDeps.invalidateCaches(doc.slug);
    },
    log: (doc, outcome, detail) =>
      logger.info(
        { ipoId: doc.ipoId, slug: doc.slug, documentId: doc.documentId, type: doc.type, outcome, detail },
        'Linked final documents (OD-344): outcome'
      ),
  };
}

/** Once per night (22:00 IST boundary). Never throws: it must not fail the closed-job wake. */
export async function runLinkedFinalDocWake(): Promise<LinkedFinalDocSummary | null> {
  if (!FEATURE_FLAGS.ENABLE_LINKED_DOC_FETCH || !FEATURE_FLAGS.ENABLE_FILING_AUTO_PERSIST) return null;
  const onSignal = () => void releaseHeldLocks().finally(() => process.exit(130));
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  try {
    const redis = getRedisClient();
    const now = new Date();
    if (!isClosedIpoJobDue(now, await readCatchUpCadenceLastRun(redis, CADENCE_KEY))) return null;
    const summary = await runLinkedFinalDocBackfill(buildLinkedFinalDocDeps(now.getTime()));
    // A held lock leaves the night open for the next closed wake.
    // So does a run outside the night window, which has no time to take an IPO.
    if (summary.attempted > 0 || (summary.stopped !== 'locked' && summary.stopped !== 'deadline')) {
      await markCatchUpCadenceRan(redis, CADENCE_KEY, CADENCE_TTL_MINUTES, now);
    }
    if (summary.attempted > 0) await recordLinkedDocProgress(redis, now);
    logger.info(summary, 'Linked final documents (OD-344): run complete');
    return summary;
  } catch (error) {
    logger.error(
      { cause: error instanceof Error ? error.message : String(error) },
      'Linked final documents (OD-344): run failed (non-fatal)'
    );
    return null;
  } finally {
    process.removeListener('SIGTERM', onSignal);
    process.removeListener('SIGINT', onSignal);
  }
}
