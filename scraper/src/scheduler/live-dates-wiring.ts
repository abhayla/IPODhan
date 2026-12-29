/**
 * Production collaborators of the live dates step (live-dates-status.ts). Built the way the opening-day
 * check builds its writer, so both write through the same door.
 */
import {
  db,
  IPORepository,
  FieldSourcesRepository,
  getRedisClient,
  createFieldProtectionService,
  resolveIpoRow,
  inferBoundVia,
  SOURCE_KEY_NO_WRITE_ERROR_NAMES,
} from '@ipodhan/shared';
import {
  DataConflictsRepository,
  FieldExtractionFailuresRepository,
  withSourceKeyLineage,
} from '@ipodhan/shared/repositories';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { ipos, ipoDetails } from '@ipodhan/shared/db/schema';
import { applyExchangeOverride } from '@ipodhan/shared/services/exchange-override';
import { and, eq, or } from 'drizzle-orm';
import { createConsolidationService, createTradingCalendar } from '../services/consolidation-factory.js';
import { buildExchangeOverrideHook } from '../services/exchange-override-hook.js';
import { redisClaims } from '../services/live-slot-miss-monitor.js';
import { sendOwnerAlert } from '../services/owner-notify.js';
import { normalizeCompanyNameForMatching, computeIpoIdentitySlug } from '../services/data-persister.js';
import { initStepLedger } from '../services/step-ledger.js';
import { recordDiscoverySteps } from '../services/step-ledger-recorders.js';
import { invalidateIPOCaches } from '../services/cache-invalidator.js';
import { fetchCurrentIssueList } from '../scrapers/nse-api-client.js';
import { fetchBSEBoard, fetchBSEDetail } from '../scrapers/bse-api-scraper.js';
import { checkPullNotice, type PullNoticeDeps } from '../services/exchange-pull-notice.js';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { logger } from '../utils/logger.js';
import { createOpeningDayWriter, createProvenanceRecorder, openingDayIdentity } from './opening-day-discovery.js';
import { LIVE_DATE_FIELDS, runLiveDates, type LiveDatesDeps, type LiveDatesSummary, type LiveIpoTarget } from './live-dates-status.js';

async function loadOpenTargets(todayIso: string): Promise<LiveIpoTarget[]> {
  const rows = await db
    .select({
      id: ipos.id,
      companyName: ipos.companyName,
      status: ipos.status,
      openDate: ipos.openDate,
      closeDate: ipos.closeDate,
      segment: ipos.segment,
      listingExchanges: ipos.listingExchanges,
      designatedExchange: ipoDetails.designatedExchange,
    })
    .from(ipos)
    .leftJoin(ipoDetails, eq(ipoDetails.ipoId, ipos.id))
    .where(and(eq(ipos.offeringType, 'IPO'), or(eq(ipos.status, 'OPEN'), and(eq(ipos.status, 'CLOSED'), eq(ipos.closeDate, todayIso)))));
  return rows as LiveIpoTarget[];
}

export function buildLiveDatesDeps(): LiveDatesDeps {
  const redis = getRedisClient();
  const ipoRepository = new IPORepository(db, redis);
  const fieldSources = new FieldSourcesRepository(db, redis);
  const provenance = createProvenanceRecorder(fieldSources);
  const failureRecorder = new FieldExtractionFailuresRepository(db, redis);
  const consolidation = createConsolidationService({
    fieldSourcesRepository: provenance.repo,
    dataConflictsRepository: new DataConflictsRepository(db, redis),
    listingPerformanceRepository: new ListingPerformanceRepository(db, redis),
    fieldExtractionFailuresRepository: failureRecorder,
    tradingHolidays: createTradingCalendar(db, redis),
  });
  const fieldProtection = createFieldProtectionService(db, redis);
  const write = createOpeningDayWriter({
    ipoRepository: ipoRepository as never,
    resolveIpoRow: resolveIpoRow as never,
    inferBoundVia: inferBoundVia as never,
    withSourceKeyLineage,
    noWriteErrorNames: SOURCE_KEY_NO_WRITE_ERROR_NAMES,
    fieldProtection: fieldProtection as never,
    consolidateFields: (input) => consolidation.consolidateIPOData(input as never),
    failureRecorder,
    fieldSources: fieldSources as never,
    sourceTrackingEnabled: FEATURE_FLAGS.ENABLE_SOURCE_TRACKING,
    decisionProvenance: provenance,
    afterWrite: async (ipoId, info) => {
      await initStepLedger(ipoId);
      await recordDiscoverySteps(ipoId, {
        source: info.source,
        created: info.created,
        fields: info.fields,
        offeringType: 'IPO',
        consolidated: true,
        fieldSourcesWritten: info.fieldSources.length > 0,
        fieldSourcesCount: info.fieldSources.length,
        companyName: info.companyName,
      });
    },
    normalizeName: normalizeCompanyNameForMatching,
    identitySlug: computeIpoIdentitySlug as never,
  });
  const override = buildExchangeOverrideHook({
    apply: (input) => applyExchangeOverride(db as never, input),
    send: sendOwnerAlert,
    ...redisClaims(redis as never),
    invalidateCaches: (ipoId, slug, field) => invalidateIPOCaches(redis as never, ipoId, slug, field),
  });
  const pullNotice: PullNoticeDeps = {
    storedKeys: async (ipoId) =>
      (await db.select({ bseIpoNo: ipos.bseIpoNo, symbol: ipos.symbol }).from(ipos).where(eq(ipos.id, ipoId)))[0] ?? { bseIpoNo: null, symbol: null },
    readBseDetail: fetchBSEDetail,
    writeStatus: (source, payload, ipoId) => write(source, payload, { fields: ['status'], mayWrite: (row) => row.id === ipoId }),
  };
  return {
    loadTargets: loadOpenTargets,
    // Requirement 1.9: postponed and withdrawn.
    onTarget: async (target, reading) => {
      await checkPullNotice(target, reading, pullNotice);
    },
    fetchNseList: fetchCurrentIssueList,
    fetchBseList: fetchBSEBoard,
    resolveId: async (payload) => {
      try {
        const row = await resolveIpoRow(ipoRepository, openingDayIdentity(
          { normalizeName: normalizeCompanyNameForMatching, identitySlug: computeIpoIdentitySlug as never },
          payload
        ) as never);
        return row?.id ?? null;
      } catch (error) {
        // A held, hidden or superseded record binds nothing and writes nothing; the data job reports it.
        const name = (error as { name?: string })?.name ?? '';
        if (name === 'IdentityHeldForReviewError' || SOURCE_KEY_NO_WRITE_ERROR_NAMES.has(name)) {
          logger.debug({ companyName: payload.companyName, reason: (error as Error).message }, 'live dates: record not bound');
          return null;
        }
        throw error;
      }
    },
    writeDates: (source, payload, ipoId) => write(source, payload, { fields: LIVE_DATE_FIELDS, mayWrite: (row) => row.id === ipoId }),
    storedSources: async (ipoId) =>
      Object.fromEntries(
        (await fieldSources.findByIPOId(ipoId))
          .filter((r) => r.tableName === 'ipos' && (LIVE_DATE_FIELDS as readonly string[]).includes(r.fieldName))
          .map((r) => [r.fieldName, r.source])
      ),
    recordSource: async (ipoId, fieldName, source) => {
      await fieldSources.trackFieldUpdate({ ipoId, tableName: 'ipos', fieldName, source, confidence: 95 } as never);
    },
    releaseHeld: async (ipoId, field, answers) => {
      if (await fieldProtection.isIPOLocked(ipoId)) return { holdReleased: false };
      const outcome = await override(ipoId, 'ipos', '', field, answers);
      return { holdReleased: outcome ? outcome.holdReleased : false };
    },
  };
}

/** The live job's step: never throws for one IPO; `success: false` fails the job's exit code with the causes. */
export async function runLiveDatesStep(now: Date = new Date()): Promise<LiveDatesSummary & { success: boolean; errors: string[] }> {
  const summary = await runLiveDates(buildLiveDatesDeps(), now);
  return { ...summary, success: summary.failures.length === 0, errors: summary.failures };
}
