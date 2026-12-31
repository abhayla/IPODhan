/**
 * Workflow 1 requirement 1.30: one day after closing, an NSE SME or BSE SME IPO goes into the 09:00 IST
 * admin digest when a category subscription is blank without a reason, or NII still counts the market
 * maker's shares. It reads and reports only: it writes no IPO value and never fails the data run.
 *
 * A blank has a reason only when the issue does not have that category, or an admin holds that category or
 * locks the IPO (D101: the reason is proven for that IPO). NSE states bids for SME bNII and sNII but no
 * multiple (OD-361), so a blank one is reported like any other category. A BSE SME NII the write rules left blank because they could not prove
 * it (OD-277) is reported in its own group. A category is reported again only when its state changes, and
 * counts as reported only after an accepted digest held it.
 */
import { sql } from 'drizzle-orm';
import { db, getRedisClient, createFieldProtectionService } from '@ipodhan/shared';
import { SubscriptionRepository } from '@ipodhan/shared/repositories';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { SUBSCRIPTION_CATEGORY_FILL_METHOD } from '@ipodhan/shared/utils/subscription-finality';
import { logger } from '../utils/logger.js';
import { istDayMinus } from '../scheduler/final-subscription-pass.js';
import { isUnstatedZero, planStoredSmeNii, SUBSCRIPTION_CATEGORY_KEYS, type StoredSmeNii } from './subscription-reading-rules.js';
import {
  istMinuteOfDay,
  editorLink,
  ADMIN_DIGEST_TIME_IST_MINUTES,
  ADMIN_EVENT_LABELS,
  type DigestSmeEntry,
  type DigestSmePart,
  type RecordedAdminEvent,
} from './admin-alerts.js';

/** D177: only IPOs closed within this many days are checked. */
export const SME_CHECK_WINDOW_DAYS = 7;
/** Longer than the window, so an unchanged finding is never reported twice. */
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
  isLocked(ipoId: string): Promise<boolean>;
  /** True when an admin holds this one column of the IPO's subscription. */
  isHeld(ipoId: string, column: string): Promise<boolean>;
  /** The state of this category when last reported; '' or null = nothing wrong then. */
  lastState(key: string): Promise<string | null>;
  saveState(key: string, state: string): Promise<void>;
}

type Finding = Pick<RecordedAdminEvent, 'type' | 'field' | 'detail'>;

const blankFinding = (column: string, detail: string): Finding => ({ type: 'sme-category-blank', field: `subscriptions.${column}`, detail });

/** True when the issue has this category, so a blank needs explaining. */
function hasCategory(times: string, ipo: SmeCheckIpo, offered: number, reading: ShownReading): boolean {
  if (offered > 0) return true;
  if (times === 'bNIISubscription' || times === 'sNIISubscription') {
    // A book-built issue splits NII on NSE; BSE is judged by whether its book states the split.
    const split = [reading.bNiiSharesBid, reading.sNiiSharesBid].some((bid) => bid !== null && bid !== undefined);
    return ipo.issueType !== 'FIXED_PRICE' && (reading.scope !== 'BSE_ONLY' || split);
  }
  if (times === 'qibSubscription') return ipo.issueType !== 'FIXED_PRICE' && ipo.qibReserved !== 0;
  if (times === 'employeeSubscription') return (ipo.employeeReserved ?? 0) > 0;
  return times === 'niiSubscription' || times === 'retailSubscription';
}

const isBlank = (reading: ShownReading, [times, offered, bid]: readonly [string, string, string]): boolean => {
  const value = reading[times];
  return value === null || value === undefined || value === '' || isUnstatedZero(value, reading[offered], reading[bid]);
};

function countsMarketMaker(ipo: SmeCheckIpo, reading: ShownReading): boolean {
  if (reading.scope === 'BSE_ONLY') {
    const plan = planStoredSmeNii({ ...reading, timestamp: reading.timestamp.toISOString() }, ipo);
    if (plan.verdict === 'RECALCULATED' || plan.verdict === 'BLANKED') return true;
  }
  const { niiReserved, marketMakerShares } = ipo;
  return !!niiReserved && !!marketMakerShares && Number(reading.niiSharesOffered) === niiReserved + marketMakerShares;
}

export function judgeSmeCategories(ipo: SmeCheckIpo, reading: ShownReading | null, niiFromChittorgarh: boolean): Finding[] {
  if (!reading) return [blankFinding('totalSubscription', 'no subscription figures at all after closing')];
  const findings: Finding[] = [];
  for (const keys of SUBSCRIPTION_CATEGORY_KEYS) {
    const [times, offeredKey] = keys;
    if (!isBlank(reading, keys) || !hasCategory(times, ipo, Number(reading[offeredKey] ?? 0), reading)) continue;
    // The page shows these bids with the market maker note, so they are not blank (requirement 1.31).
    if (reading.niiMayIncludeMarketMaker === true && (times === 'niiSubscription' || times === 'bNIISubscription') && reading[keys[2]] != null) continue;
    // Other categories were read, so this NII is the write rule's blank and not a missing reading.
    const onPurpose = times === 'niiSubscription' && reading.scope === 'BSE_ONLY' && SUBSCRIPTION_CATEGORY_KEYS.some((other) => !isBlank(reading, other));
    findings.push(onPurpose
      ? { type: 'sme-category-not-proven', field: `subscriptions.${times}`, detail: 'NII left blank: the market maker could not be taken out (OD-277)' }
      : blankFinding(times, `${times} is blank`));
  }
  const nii = SUBSCRIPTION_CATEGORY_KEYS.find(([times]) => times === 'niiSubscription')!;
  if (!niiFromChittorgarh && !isBlank(reading, nii) && countsMarketMaker(ipo, reading)) {
    findings.push({ type: 'sme-nii-market-maker', field: 'subscriptions.niiSubscription', detail: `NII ${reading.niiSubscription} on ${reading.niiSharesOffered} shares, market maker ${ipo.marketMakerShares ?? 'not known'}` });
  }
  return findings;
}

const CHECKED_FIELDS = ['totalSubscription', ...SUBSCRIPTION_CATEGORY_KEYS.map(([times]) => times)].map((column) => `subscriptions.${column}`);

const errorText = (error: unknown): string => {
  const cause = (error as { cause?: { message?: string } } | null)?.cause?.message;
  const message = error instanceof Error ? error.message : String(error);
  return cause ? `${message} (${cause})` : message;
};

/** The digest line's reason: one line, short, and never the SQL of a failed query. */
const MAX_REASON_CHARS = 160;
const plainReason = (error: unknown): string => {
  const cause = (error as { cause?: { message?: string } } | null)?.cause?.message;
  const raw = cause || (error instanceof Error ? error.message : String(error));
  const text = raw.replace(/\s+/g, ' ').replace(/Failed query:.*/i, 'a database query failed');
  return text.length > MAX_REASON_CHARS ? `${text.slice(0, MAX_REASON_CHARS)}...` : text;
};

/** The digest's line when the check did not finish, so a clean digest never hides a broken check. */
const notFinished = (reason: string): string => `- SME category check did not finish: ${reason}`;

export async function runSmeCategoryCheck(deps: SmeCategoryCheckDeps, now: Date): Promise<DigestSmePart | null> {
  if (istMinuteOfDay(now) < ADMIN_DIGEST_TIME_IST_MINUTES) return null;
  let ipos: SmeCheckIpo[];
  try {
    ipos = await deps.loadClosed(istDayMinus(now, SME_CHECK_WINDOW_DAYS), istDayMinus(now, 1));
  } catch (error) {
    logger.warn({ reason: errorText(error) }, 'SME category check: IPOs not read (non-fatal)');
    return { failure: notFinished(plainReason(error)), entries: [] };
  }
  const entries: DigestSmeEntry[] = [];
  const failed: string[] = [];
  // Oldest close first: what does not fit in today's message has the fewest days left in the window.
  for (const ipo of [...ipos].sort((a, b) => a.closeDate.localeCompare(b.closeDate) || a.slug.localeCompare(b.slug))) {
    try {
      if (await deps.isLocked(ipo.ipoId)) continue;
      const reading = await deps.shownReading(ipo.ipoId);
      const fromChittorgarh = !!reading && (await deps.niiFromChittorgarh(ipo.ipoId, reading.id));
      const findings: Finding[] = [];
      for (const finding of judgeSmeCategories(ipo, reading, fromChittorgarh)) {
        if (!(await deps.isHeld(ipo.ipoId, finding.field.split('.')[1]!))) findings.push(finding);
      }
      const texts: string[] = [];
      const toSave: Array<[string, string]> = [];
      for (const field of CHECKED_FIELDS) {
        const finding = findings.find((f) => f.field === field);
        const state = finding?.type ?? '';
        const key = `sme-category-state:${ipo.ipoId}:${field}`;
        if (((await deps.lastState(key)) ?? '') === state) continue;
        if (finding) {
          texts.push(`${ADMIN_EVENT_LABELS[finding.type]} (${finding.field.split('.')[1]})`);
          toSave.push([key, state]);
        } else {
          await deps.saveState(key, state);
        }
      }
      if (texts.length === 0) continue;
      entries.push({
        line: `- ${ipo.companyName} (${ipo.status}): ${texts.join('; ')} - ${editorLink(ipo.slug)}`,
        accepted: async () => {
          for (const [key, state] of toSave) await deps.saveState(key, state);
        },
      });
    } catch (error) {
      logger.warn({ slug: ipo.slug, reason: errorText(error) }, 'SME category check: IPO not checked (non-fatal)');
      failed.push(`${ipo.slug}: ${plainReason(error)}`);
    }
  }
  logger.info({ checked: ipos.length, toReport: entries.length }, 'SME category check (requirement 1.30)');
  return { failure: failed.length ? notFinished(`${failed.length} IPO(s), first ${failed[0]}`) : null, entries };
}

function productionDeps(): SmeCategoryCheckDeps {
  const redis = getRedisClient();
  const subscriptions = new SubscriptionRepository(db, redis);
  const protection = createFieldProtectionService(db, redis);
  const env = process.env.DEPLOY_SLOT ?? 'unknown-env';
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
    isLocked: (ipoId) => protection.isIPOLocked(ipoId),
    isHeld: async (ipoId, column) => (await protection.isFieldProtected(ipoId, 'subscriptions', column)).isProtected,
    lastState: (key) => redis.get(`${env}:${key}`),
    saveState: async (key, state) => void (await redis.set(`${env}:${key}`, state, 'EX', REPORTED_TTL_SECONDS)),
  };
}

/** The digest's SME part, asked for when the day's digest is built. Never throws. */
export async function reportSmeCategoryProblems(now: Date): Promise<DigestSmePart | null> {
  try {
    return await runSmeCategoryCheck(productionDeps(), now);
  } catch (error) {
    logger.warn({ reason: errorText(error) }, 'SME category check failed (non-fatal)');
    return { failure: notFinished(plainReason(error)), entries: [] };
  }
}
