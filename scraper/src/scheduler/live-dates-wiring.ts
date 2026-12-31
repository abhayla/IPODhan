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
  findSourceKeysForIpo,
} from '@ipodhan/shared/repositories';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { ipos, ipoDetails } from '@ipodhan/shared/db/schema';
import { applyExchangeOverride } from '@ipodhan/shared/services/exchange-override';
import { and, eq, gte, inArray, isNull, or } from 'drizzle-orm';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { strictIdentityCompanyName } from '@ipodhan/shared/utils/identity-decoration';
import { createConsolidationService, createTradingCalendar } from '../services/consolidation-factory.js';
import { buildExchangeOverrideHook } from '../services/exchange-override-hook.js';
import { redisClaims } from '../services/live-slot-miss-monitor.js';
import { sendOwnerAlert } from '../services/owner-notify.js';
import { normalizeCompanyNameForMatching, computeIpoIdentitySlug } from '../services/data-persister.js';
import { initStepLedger } from '../services/step-ledger.js';
import { recordDiscoverySteps } from '../services/step-ledger-recorders.js';
import { invalidateIPOCaches } from '../services/cache-invalidator.js';
import { fetchCurrentIssueList } from '../scrapers/nse-api-client.js';
import { fetchBSEBoard, fetchBSEDetail, readBsePriceBand } from '../scrapers/bse-api-scraper.js';
import { recordRefusedBand } from '../services/source-answers.js';
import { checkPullNotice, type PullNoticeDeps } from '../services/exchange-pull-notice.js';
import { alertUnwrittenNotice } from '../services/stated-pull-notice.js';
import {
  fetchNoticeFeed,
  fetchNoticeText,
  runBseCircularCheck,
  type CircularIpo,
  type CircularStepSummary,
} from '../services/bse-circular-step.js';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { logger } from '../utils/logger.js';
import { createOpeningDayWriter, createProvenanceRecorder, openingDayIdentity, type OpeningDayPayload } from './opening-day-discovery.js';
import { recordCounts, type RecordFacts } from './live-dates-name-proof.js';
import { createStatusFollower } from './live-dates-status-follow.js';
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
    .where(and(eq(ipos.offeringType, 'IPO'), or(eq(ipos.status, 'OPEN'), and(eq(ipos.status, 'CLOSED'), gte(ipos.closeDate, todayIso)))));
  return rows as LiveIpoTarget[];
}

/** Every IPO that has not finished bidding: a postponement is often announced before the open date. */
async function loadCircularTargets(todayIso: string): Promise<CircularIpo[]> {
  return db
    .select({ id: ipos.id, companyName: ipos.companyName, status: ipos.status, openDate: ipos.openDate, closeDate: ipos.closeDate, symbol: ipos.symbol })
    .from(ipos)
    .where(and(
      eq(ipos.offeringType, 'IPO'),
      isNull(ipos.hiddenAt),
      or(inArray(ipos.status, ['UPCOMING', 'OPEN', 'POSTPONED']), and(eq(ipos.status, 'CLOSED'), gte(ipos.closeDate, todayIso))),
    ));
}

async function matchesStored(ipoId: string, payload: OpeningDayPayload): Promise<boolean> {
  const [row] = await db.select().from(ipos).where(eq(ipos.id, ipoId));
  if (!row) return false;
  const name = strictIdentityCompanyName(payload.companyName);
  const pages = await db.select({ companyName: ipos.companyName }).from(ipos).where(and(eq(ipos.offeringType, 'IPO'), isNull(ipos.hiddenAt)));
  return recordCounts({
    readFacts: () => bseListFacts(payload, ipoId),
    payload,
    storedSymbol: row.symbol,
    keys: await findSourceKeysForIpo(db as never, ipoId),
    row: row as never,
    sameNamePages: pages.filter((p) => strictIdentityCompanyName(p.companyName) === name).length,
  });
}

/** BSE's board states no price or lot; its detail record does. */
export async function bseListFacts(payload: OpeningDayPayload, ipoId: string): Promise<RecordFacts | null> {
  const ipoNo = Number(payload.sourceKeys.find((k) => k.source === 'BSE' && k.keyType === 'BSE_IPO_NO')?.keyValue);
  if (payload.listingExchange !== 'BSE' || !ipoNo) return null;
  const detail = await fetchBSEDetail(ipoNo);
  if (!detail) return null;
  const price = readBsePriceBand(detail, 'live-dates', payload.companyName, { fixedPrice: true });
  // Read only for a record whose name matches exactly one IPO page (recordCounts), so the answer is that IPO's.
  if (price.refused) await recordRefusedBand(db, ipoId, 'BSE', { printed: detail.Price_Band, reason: price.refused });
  return { priceRangeMin: price.min, priceRangeMax: price.max, lotSize: Number(String(detail.Market_Lot ?? '').replace(/,/g, '')) || null };
}

export function buildLiveDatesDeps(): LiveDatesDeps & {
  writeNotice: PullNoticeDeps['writeStatus'];
  alertUnwritten: NonNullable<PullNoticeDeps['alertUnwritten']>;
} {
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
    recordRefusedBand: (ipoId, band) => recordRefusedBand(db, ipoId, 'BSE', band),
    writeStatus: (source, payload, ipoId) =>
      write(source, payload, { fields: ['status'], mayWrite: (row) => row.id === ipoId, statedPullNotice: true }),
    alertUnwritten: (notice) => alertUnwrittenNotice(notice, {
      send: sendOwnerAlert,
      isClaimed: redisClaims(redis as never).isClaimed,
      // Longer than any issue stays open, so one unsaved notice alerts once.
      claim: async (key) => void (await redis.set(key, '1', 'EX', 2_592_000)),
    }),
  };
  return {
    writeNotice: pullNotice.writeStatus,
    alertUnwritten: pullNotice.alertUnwritten!,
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
    matches: (ipoId, payload) => matchesStored(ipoId, payload),
    writeDates: (source, payload, ipoId) => write(source, payload, { fields: LIVE_DATE_FIELDS, mayWrite: (row) => row.id === ipoId }),
    followStatus: createStatusFollower({
      readRow: async (ipoId) => {
        const [row] = await db
          .select({ id: ipos.id, slug: ipos.slug, segment: ipos.segment, status: ipos.status, openDate: ipos.openDate, closeDate: ipos.closeDate })
          .from(ipos)
          .where(eq(ipos.id, ipoId));
        return row ?? null;
      },
      isLocked: (ipoId) => fieldProtection.isIPOLocked(ipoId),
      statusSource: async (ipoId) =>
        (await fieldSources.findByIPOId(ipoId)).find((r) => r.tableName === 'ipos' && r.fieldName === 'status')?.source ?? null,
      ipoRepository: ipoRepository as never,
      fieldSources: fieldSources as never,
      sourceTrackingEnabled: FEATURE_FLAGS.ENABLE_SOURCE_TRACKING,
    }),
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

/** Requirement 1.9: postponements announced only in a BSE circular, on every live wake. */
export async function runBseCircularStep(now: Date = new Date()): Promise<CircularStepSummary> {
  const redis = getRedisClient();
  const shared = buildLiveDatesDeps();
  const env = process.env.DEPLOY_SLOT ?? 'unknown-env';
  const lastReadKey = `bse-circular:last-read:${env}`;
  return runBseCircularCheck({
    // Off until a subject that is not exactly understood can never write Postponed (PR 2462 review, third check).
    autoPostpone: false,
    loadTargets: loadCircularTargets,
    fetchFeed: fetchNoticeFeed,
    fetchNoticeText,
    writeStatus: (source, payload, ipoId) => shared.writeNotice(source, payload, ipoId),
    alertUnwritten: shared.alertUnwritten,
    env,
    loadLastRead: async () => {
      const [at, day] = String((await redis.get(lastReadKey)) ?? '').split('|');
      return Number(at) ? { at: Number(at), day: day ?? '' } : null;
    },
    saveLastRead: async ({ at, day }) => void (await redis.set(lastReadKey, `${at}|${day}`)),
    isClaimed: redisClaims(redis as never).isClaimed,
    claim: async (key) => void (await redis.set(key, '1', 'EX', 2_592_000)),
    send: sendOwnerAlert,
  }, istDayIso(now), now.getTime());
}
