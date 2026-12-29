/**
 * Workflow 1 requirement 1.30: one day after closing, an NSE SME or BSE SME IPO goes into the 09:00 IST
 * admin digest when a category subscription is blank without a reason, or NII still counts the market
 * maker's shares. It reads and reports only: it writes no IPO value and never fails the data run.
 *
 * A blank has a reason only when the issue does not have that category, or an admin holds the IPO (D101:
 * the reason is proven for that IPO). A figure the write rules could not prove is reported.
 */
import { sql } from 'drizzle-orm';
import { db, getRedisClient, createFieldProtectionService } from '@ipodhan/shared';
import { SubscriptionRepository } from '@ipodhan/shared/repositories';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { SUBSCRIPTION_CATEGORY_FILL_METHOD } from '@ipodhan/shared/utils/subscription-finality';
import { logger } from '../utils/logger.js';
import { isSubscriptionWriteProtected, istDayMinus } from '../scheduler/final-subscription-pass.js';
import { isUnstatedZero, planStoredSmeNii, SUBSCRIPTION_CATEGORY_KEYS, type StoredSmeNii } from './subscription-reading-rules.js';
import { istMinuteOfDay, redisDigestStore, ADMIN_DIGEST_TIME_IST_MINUTES, type RecordedAdminEvent } from './admin-alerts.js';

/** D177: only IPOs closed within this many days are checked. */
export const SME_CHECK_WINDOW_DAYS = 7;
/** Longer than the window, so a finding is never reported twice. */
const REPORTED_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface SmeCheckIpo {
  ipoId: string;
  slug: string;
  companyName: string;
  status: string;
  closeDate: string;
  issueType: string | null;
  marketMakerShares: number | null;
  /** Shares reserved per category as stored from the offer document; null = not known. */
  qibReserved: number | null;
  niiReserved: number | null;
  employeeReserved: number | null;
}

/** The stored reading the page shows. */
export type ShownReading = Omit<StoredSmeNii, 'timestamp'> & { id: string; scope: string | null; timestamp: Date } & Record<string, unknown>;

export interface SmeCategoryCheckDeps {
  loadClosed(fromIso: string, toIso: string): Promise<SmeCheckIpo[]>;
  shownReading(ipoId: string): Promise<ShownReading | null>;
  /** A Chittorgarh-filled NII already leaves the market maker out (OD-319). */
  niiFromChittorgarh(ipoId: string, snapshotId: string): Promise<boolean>;
  isProtected(ipoId: string): Promise<boolean>;
  wasReported(key: string): Promise<boolean>;
  markReported(key: string): Promise<void>;
  record(event: RecordedAdminEvent): Promise<void>;
}

type Finding = Pick<RecordedAdminEvent, 'type' | 'field' | 'detail'>;

const blankFinding = (column: string, detail: string): Finding => ({ type: 'sme-category-blank', field: `subscriptions.${column}`, detail });

/** True when the issue has this category, so a blank needs explaining. */
function hasCategory(times: string, ipo: SmeCheckIpo, offered: number): boolean {
  if (offered > 0) return true;
  if (times === 'qibSubscription') return ipo.issueType !== 'FIXED_PRICE' && ipo.qibReserved !== 0;
  if (times === 'employeeSubscription') return (ipo.employeeReserved ?? 0) > 0;
  return times === 'niiSubscription' || times === 'retailSubscription';
}

function countsMarketMaker(ipo: SmeCheckIpo, reading: ShownReading): boolean {
  if (reading.scope === 'BSE_ONLY') {
    const plan = planStoredSmeNii({ ...reading, timestamp: reading.timestamp.toISOString() }, ipo);
    if (plan.verdict === 'RECALCULATED' || (plan.verdict === 'BLANKED' && reading.niiSubscription !== null)) return true;
  }
  const { niiReserved, marketMakerShares } = ipo;
  return !!niiReserved && !!marketMakerShares && Number(reading.niiSharesOffered) === niiReserved + marketMakerShares;
}

export function judgeSmeCategories(ipo: SmeCheckIpo, reading: ShownReading | null, niiFromChittorgarh: boolean): Finding[] {
  if (!reading) return [blankFinding('totalSubscription', 'no subscription figures at all after closing')];
  const findings: Finding[] = [];
  for (const [times, offeredKey, bidKey] of SUBSCRIPTION_CATEGORY_KEYS) {
    const value = reading[times];
    const blank = value === null || value === undefined || value === '' || isUnstatedZero(value, reading[offeredKey], reading[bidKey]);
    if (blank && hasCategory(times, ipo, Number(reading[offeredKey] ?? 0))) findings.push(blankFinding(times, `${times} is blank`));
  }
  if (!niiFromChittorgarh && countsMarketMaker(ipo, reading)) {
    findings.push({ type: 'sme-nii-market-maker', field: 'subscriptions.niiSubscription', detail: `NII ${reading.niiSubscription} on ${reading.niiSharesOffered} shares, market maker ${ipo.marketMakerShares ?? 'not known'}` });
  }
  return findings;
}

const errorText = (error: unknown): string => {
  const cause = (error as { cause?: { message?: string } } | null)?.cause?.message;
  const message = error instanceof Error ? error.message : String(error);
  return cause ? `${message} (${cause})` : message;
};

export async function runSmeCategoryCheck(deps: SmeCategoryCheckDeps, now: Date): Promise<void> {
  if (istMinuteOfDay(now) < ADMIN_DIGEST_TIME_IST_MINUTES) return;
  let ipos: SmeCheckIpo[];
  try {
    ipos = await deps.loadClosed(istDayMinus(now, SME_CHECK_WINDOW_DAYS), istDayMinus(now, 1));
  } catch (error) {
    logger.warn({ reason: errorText(error) }, 'SME category check: IPOs not read (non-fatal)');
    return;
  }
  let reported = 0;
  for (const ipo of ipos) {
    try {
      if (await deps.isProtected(ipo.ipoId)) continue;
      const reading = await deps.shownReading(ipo.ipoId);
      const fromChittorgarh = !!reading && (await deps.niiFromChittorgarh(ipo.ipoId, reading.id));
      for (const finding of judgeSmeCategories(ipo, reading, fromChittorgarh)) {
        const key = `sme-category-check:${finding.type}:${ipo.ipoId}:${finding.field}`;
        if (await deps.wasReported(key)) continue;
        await deps.record({ ...finding, at: now.toISOString(), ipoId: ipo.ipoId, slug: ipo.slug, companyName: ipo.companyName, status: ipo.status });
        await deps.markReported(key);
        reported++;
      }
    } catch (error) {
      logger.warn({ slug: ipo.slug, reason: errorText(error) }, 'SME category check: IPO not checked (non-fatal)');
    }
  }
  logger.info({ checked: ipos.length, reported }, 'SME category check (requirement 1.30)');
}

function productionDeps(): SmeCategoryCheckDeps {
  const redis = getRedisClient();
  const subscriptions = new SubscriptionRepository(db, redis);
  const protection = createFieldProtectionService(db, redis);
  const env = process.env.DEPLOY_SLOT ?? 'unknown-env';
  const store = redisDigestStore(redis as unknown as Parameters<typeof redisDigestStore>[0], env);
  return {
    loadClosed: async (fromIso, toIso) => {
      const res = await db.execute(sql`
        SELECT i.id::text AS "ipoId", i.slug, i.company_name AS "companyName", i.status::text AS status,
               i.close_date::text AS "closeDate", d.issue_type::text AS "issueType",
               d.market_maker_shares::float8 AS "marketMakerShares", d.qib_shares_offered::float8 AS "qibReserved",
               d.nii_shares_offered::float8 AS "niiReserved", d.employee_shares_offered::float8 AS "employeeReserved"
          FROM ipos i LEFT JOIN ipo_details d ON d.ipo_id = i.id
         WHERE i.segment::text = 'SME' AND i.offering_type::text = 'IPO' AND i.hidden_at IS NULL
           AND i.status::text <> 'WITHDRAWN' AND i.close_date BETWEEN ${fromIso}::date AND ${toIso}::date`);
      return (res as unknown as { rows: SmeCheckIpo[] }).rows;
    },
    shownReading: async (ipoId) => (await subscriptions.findShown(ipoId)) as unknown as ShownReading | null,
    niiFromChittorgarh: async (ipoId, snapshotId) => {
      const res = await db.execute(sql`
        SELECT 1 FROM field_sources
         WHERE ipo_id = ${ipoId}::uuid AND table_name = 'subscriptions' AND field_name = 'niiSubscription'
           AND source::text = 'CHITTORGARH' AND data_lineage->>'method' = ${SUBSCRIPTION_CATEGORY_FILL_METHOD}
           AND data_lineage->>'snapshotId' = ${snapshotId} LIMIT 1`);
      return (res as unknown as { rows: unknown[] }).rows.length > 0;
    },
    isProtected: (ipoId) => isSubscriptionWriteProtected(protection, ipoId),
    wasReported: async (key) => (await redis.exists(`${env}:${key}`)) > 0,
    markReported: async (key) => void (await redis.set(`${env}:${key}`, '1', 'EX', REPORTED_TTL_SECONDS)),
    record: store.record,
  };
}

/** The data wake's one call, before the digest is built. Never throws. */
export async function reportSmeCategoryProblems(): Promise<void> {
  try {
    await runSmeCategoryCheck(productionDeps(), new Date());
  } catch (error) {
    logger.warn({ reason: errorText(error) }, 'SME category check failed (non-fatal)');
  }
}
