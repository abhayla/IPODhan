/**
 * OD-176: the final-subscription pass.
 *
 * WHY IT EXISTS (measured 2026-12-12, Chittorgarh vs ipodhan.com): the live-figures job reads
 * subscription only for IPOs whose stored status is OPEN, from 10:00 to the 19:30 scan (D297). The exchanges publish
 * the closing day's consolidated figure after bidding ends, and the status flips to CLOSED at
 * the next IST midnight, so NO job ever reads the final figure. Encube Ethicals (closed
 * 7 Dec) stayed at 81.75x against 85.96x on the exchange; TMC 3.32 vs 3.50, Travelstack 0.95
 * vs 0.96.
 *
 * WHAT IT DOES: for each IPO that closed today (after the 19:30 scan) or in the
 * last FINAL_PASS_WINDOW_DAYS days, fetch the consolidated NSE figure and write it through the
 * same door as every live figure (`createSubscriptionSnapshot`, which keeps the never-reduce
 * guard). An IPO with no answer is retried on later wakes up to MAX_ATTEMPTS, then left alone.
 *
 * WHAT IS FINAL (E-final-subscription-early): the exchange sends no "final" mark, so a figure is
 * final only when two readings taken after bidding closed agree, the second on a later IST day;
 * that fact is then recorded against the snapshot, which is what lets the page say "Final".
 * Until then, and whenever the stored reading is from before the close or has no share counts (in
 * total or for a category that states a multiple), the IPO is asked again for FINAL_PASS_REASK_DAYS days.
 * A stored total is replaced by a LOWER one, and a confirmed figure gets another or a newly filled category
 * multiple, only when the same reading (total and categories) comes on two different IST days after the close
 * with no different reading between them (requirement 1.28). Two readings on one day never confirm anything.
 * A reading refused for what it says (a category gone, a zero lower total, no exchange time) still counts as
 * a different one; an answer timed before the close, or one a source held to strict checks cannot vouch for,
 * is not a reading of the closed book and counts for nothing.
 *
 * SOURCE: NSE `/api/ipo-active-category`, whole-market (CONSOLIDATED), the only exchange
 * endpoint carrying both books. A BSE-only IPO has one book, so BSE's answer is its final
 * figure (D54). NSE SME and BSE answers for a closed issue are not yet proven, so those
 * candidates are `unproven`: they never fail the live job.
 */

import { and, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '@ipodhan/shared/db/schema';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { biddingCutoffMs } from '@ipodhan/shared/utils/bidding-cutoff';
import type { ScrapedSubscription } from '../utils/validators.js';
import logger from '../utils/logger.js';
import { LIVE_SCAN_END_MINUTE_IST } from './due-step-cycle.js';
import { categoryFigures, changesSharesBid, fillsBidOnlyCategory, lacksStoredFigure, readingCorrectsCategory, readingGainsCounts, storedHundredths, type SubscriptionCounts } from '../services/subscription-count-gaps.js';
import { SUBSCRIPTION_CATEGORY_KEYS } from '../services/subscription-reading-rules.js';

/** An IPO is read for its final figure on its close day (after the 19:30 scan) and for this many days after. */
export const FINAL_PASS_WINDOW_DAYS = 2;
/** An IPO whose figure is not yet final, or has no share counts (D94), is asked again for this many days after its close. */
export const FINAL_PASS_REASK_DAYS = 30;
/** Attempts per IPO (per IST day up to FINAL_PASS_DAILY_ATTEMPTS_DAYS); a failed attempt is retried by a later wake. */
export const FINAL_PASS_MAX_ATTEMPTS = 6;
/** Up to this many days after the close the attempt cap is per IST day, so a used-up IPO is asked again by itself. */
export const FINAL_PASS_DAILY_ATTEMPTS_DAYS = 7;
/**
 * Bump when a subscription reader this pass calls changes what it can read. The attempt count is kept per
 * reader version, so an IPO an older reader failed on is asked again at once (2: OD-310, BSE bids only;
 * 3: category share counts and NSE SME category bids; 4: OD-397, NSE SME NII with the market maker note).
 */
export const FINAL_SUBSCRIPTION_READER_VERSION = 4;
/** At most one attempt per IPO per this many seconds, so the attempts spread over the window instead of burning in two hours. */
export const FINAL_PASS_ATTEMPT_SPACING_SECONDS = 55 * 60;
export type FinalPassStage = 'close-day' | 'final' | 'shares';
const IST_OFFSET_MS = 330 * 60_000;
/** Longer than the re-ask window, so a confirmed figure is not read again. */
const DONE_TTL_SECONDS = 40 * 24 * 60 * 60;
/** The count must outlive the whole re-ask window, or the cap starts again (R-PR2171 W6). */
const ATTEMPTS_TTL_SECONDS = DONE_TTL_SECONDS;

export interface FinalPassCandidate {
  id: string;
  companyName: string;
  /** NSE symbol; '' for a BSE-only IPO. */
  symbol: string;
  /** IST close date, YYYY-MM-DD. */
  closeDate: string;
  /** Set for a BSE-only IPO: BSE's issue number, and BSE is read instead of NSE. */
  bseIpoNo?: number;
  unproven?: boolean;
}

export type FinalPassOutcome =
  | 'WRITTEN'
  | 'ALREADY_FINAL'
  | 'SUPPRESSED'
  | 'NOT_AVAILABLE'
  | 'PROTECTED'
  | 'NOT_DUE'
  | 'ATTEMPTS_EXHAUSTED'
  | 'ERROR';

export interface FinalPassItem {
  ipoId: string;
  companyName: string;
  closeDate: string;
  outcome: FinalPassOutcome;
  attempt?: number;
  previousTotal?: number | null;
  finalTotal?: number;
  /** The underlying cause for ERROR / NOT_AVAILABLE, so a bare count never stands alone. */
  cause?: string;
}

export interface FinalPassSummary {
  items: FinalPassItem[];
  /** Failures that should fail the live job's exit code (ERROR, or the last attempt finding nothing). */
  errors: string[];
}

/** The stored reading a new one is compared with: same book only (never one exchange against both). */
export interface StoredReading {
  /** The snapshot row. */
  id: string;
  total: number;
  /** The reading's own time (the exchange's, when it sends one). */
  at: string | Date;
  hasShares: boolean;
  /** The stored share counts and multiples, to tell whether a new answer adds any. */
  counts?: SubscriptionCounts;
  /** A Chittorgarh fill, which an exchange's lower figure may replace. */
  chittorgarhFill?: boolean;
  /** True when this snapshot is already recorded as confirmed final. */
  confirmed: boolean;
}

export interface FinalPassDeps {
  loadCandidates(fromIso: string, toIso: string): Promise<FinalPassCandidate[]>;
  isDone(ipoId: string, stage: FinalPassStage): Promise<boolean>;
  /**
   * Counts this attempt and returns its 1-based number, or 0 when an attempt was made less than the spacing ago.
   * `day` starts a separate count for that IST day. Must throw when state cannot be kept.
   */
  claimAttempt(ipoId: string, day?: string): Promise<number>;
  markDone(ipoId: string, stage: FinalPassStage): Promise<void>;
  fetchFinal(candidate: FinalPassCandidate): Promise<ScrapedSubscription | null>;
  /** The newest persisted reading for the IPO, or null when none. */
  latest(candidate: FinalPassCandidate): Promise<StoredReading | null>;
  /** Records that this snapshot is the confirmed final figure. */
  confirm(candidate: FinalPassCandidate, snapshotId: string): Promise<void>;
  /** The last reading and the IST day it was first seen in a row ("<day>|<total and category figures>"), or null. */
  heldCorrection(ipoId: string): Promise<string | null>;
  holdCorrection(ipoId: string, figures: string | null): Promise<void>;
  /** Writes through createSubscriptionSnapshot; null when its own guard declined the write. */
  persist(ipoId: string, subscription: ScrapedSubscription, options?: { lowerRepeatedAfterClose: true }): Promise<string | null>;
  /** The answer as the write door would store it (subscription-reading-rules); absent = unchanged. */
  asStored?(candidate: FinalPassCandidate, fetched: ScrapedSubscription): Promise<ScrapedSubscription>;
  /**
   * Keeps on the reading's mark that the exchange's newest after-close answer differs from it (null: it agrees
   * again), so the nightly check can list a figure still called final after the exchange moved.
   */
  noteExchangeAnswer?(ipoId: string, snapshotId: string, answer: { total: number; at: string } | null): Promise<void>;
  /** True when an admin lock or subscription field protection covers the IPO. */
  isProtected(ipoId: string): Promise<boolean>;
}

function istMinutesOfDay(now: Date): number {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

function dayIndex(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

export function istDayMinus(now: Date, days: number): string {
  return istDayIso(new Date(now.getTime() - days * 86_400_000));
}

/**
 * Is this IPO's final figure due to be read at `now`? Close day: only after the bidding window
 * ends (the 19:30 half hour belongs to the live job, D297). Later days: through the window.
 */
export function isFinalFigureDue(now: Date, closeDateIso: string): boolean {
  const today = istDayIso(now);
  if (closeDateIso === today) return istMinutesOfDay(now) >= LIVE_SCAN_END_MINUTE_IST;
  const daysSince = dayIndex(today) - dayIndex(closeDateIso);
  return daysSince >= 1 && daysSince <= FINAL_PASS_WINDOW_DAYS;
}

/**
 * Why an exchange answer for a closed issue may not stand as the after-close figure; null when it may.
 * Shared with the early-reading repair. `strict` also refuses a zero, a lower or an untimed answer
 * (a source whose closed-issue answers are not proven).
 */
export function exchangeAnswerDoubt(fetched: ScrapedSubscription, closeDate: string, previous: number | null, strict: boolean): string | null {
  if (Date.parse(fetched.timestamp) < biddingCutoffMs(closeDate)) return 'the exchange answer is timed before bidding closed';
  if (!strict) return null;
  if (!(fetched.totalSubscription > 0)) return 'the exchange answered a zero total';
  if (previous !== null && storedHundredths(fetched.totalSubscription) < storedHundredths(previous)) {
    return `the exchange total ${fetched.totalSubscription} is below the stored ${previous}`;
  }
  return fetched.exchangeTimed ? null : 'the answer carries no exchange time';
}

/**
 * A category the reading states while the stored row shows none (a stored 0.00 was never read).
 * bNII and sNII count too; where they are blank on purpose (OD-277) the write rules take them off the reading.
 */
function fillsBlankCategory(reading: object, stored: object): boolean {
  const next = reading as SubscriptionCounts;
  const last = stored as SubscriptionCounts;
  return SUBSCRIPTION_CATEGORY_KEYS.some(
    ([times, , bid]) => (!(Number(last[times] ?? 0) > 0) && Number(next[times] ?? 0) > 0) || fillsBidOnlyCategory(next, last, times, bid)
  );
}

const isSubCategory = (times: string): boolean => times === 'bNIISubscription' || times === 'sNIISubscription';

/**
 * A category the stored row shows that the reading does not state at all. bNII and sNII are asked separately, of
 * the source's own answer: the write rules take them off a BSE SME on purpose (OD-277).
 */
function takesCategoryOff(reading: object, stored: object, subCategories = false): boolean {
  const next = reading as SubscriptionCounts;
  const last = stored as SubscriptionCounts;
  return SUBSCRIPTION_CATEGORY_KEYS.some(([times, , bid]) => isSubCategory(times) === subCategories && lacksStoredFigure(next, last, times, bid));
}

/** bNII or sNII stated by both with another figure. */
function changesSubCategory(reading: object, stored: object): boolean {
  const next = reading as SubscriptionCounts;
  const last = stored as SubscriptionCounts;
  return SUBSCRIPTION_CATEGORY_KEYS.some(
    ([times, , bid]) =>
      isSubCategory(times) &&
      ((Number(last[times] ?? 0) > 0 && (next[times] ?? '') !== '' && storedHundredths(next[times]) !== storedHundredths(last[times])) ||
        changesSharesBid(next, last, bid))
  );
}

function parseHeld(value: string | null): { day: string; figures: string } | null {
  const at = value?.indexOf('|') ?? -1;
  return value && at > 0 ? { day: value.slice(0, at), figures: value.slice(at + 1) } : null;
}

/** The note is for the nightly check only, so a failed one never stops the reading itself. */
async function noteAnswer(deps: FinalPassDeps, ipoId: string, snapshotId: string, answer: { total: number; at: string } | null): Promise<void> {
  try {
    await deps.noteExchangeAnswer?.(ipoId, snapshotId, answer);
  } catch (err) {
    logger.warn({ ipoId, snapshotId, err }, 'final-subscription: the exchange answer was not noted on the mark');
  }
}

export async function runFinalSubscriptionPass(deps: FinalPassDeps, now: Date = new Date()): Promise<FinalPassSummary> {
  const today = istDayIso(now);
  const candidates = await deps.loadCandidates(istDayMinus(now, FINAL_PASS_REASK_DAYS), today);
  const items: FinalPassItem[] = [];
  const errors: string[] = [];

  for (const c of candidates) {
    const base = { ipoId: c.id, companyName: c.companyName, closeDate: c.closeDate };
    const daysSince = dayIndex(today) - dayIndex(c.closeDate);
    const inWindow = isFinalFigureDue(now, c.closeDate);
    // Past the window the read never fails the live job.
    const late = !inWindow && daysSince > FINAL_PASS_WINDOW_DAYS && daysSince <= FINAL_PASS_REASK_DAYS;
    if (!inWindow && !late) {
      items.push({ ...base, outcome: 'NOT_DUE' });
      continue;
    }
    // The close-day evening read gives readers the figure the same night; the figure can still be
    // revised, so only a read on a LATER IST day makes it final.
    const stage: FinalPassStage = late ? 'shares' : c.closeDate === today ? 'close-day' : 'final';
    const quiet = late || !!c.unproven;
    const takenAfterClose = (at: string | Date) => (at instanceof Date ? at.getTime() : Date.parse(at)) >= biddingCutoffMs(c.closeDate);
    try {
      const stored = await deps.latest(c);
      // A "done" mark protects only a reading recorded as confirmed (or no reading at all).
      const settled = !stored || (takenAfterClose(stored.at) && stored.confirmed);
      const marked = late
        ? (await deps.isDone(c.id, 'shares')) || ((await deps.isDone(c.id, 'final')) && !!stored?.hasShares)
        : await deps.isDone(c.id, 'final');
      if (marked && settled) continue;
      if (stage === 'close-day' && (await deps.isDone(c.id, 'close-day'))) continue;
      const daily = daysSince <= FINAL_PASS_DAILY_ATTEMPTS_DAYS;
      // Past the daily cap, a reading already waiting since today must not spend the remaining attempts.
      if (!daily && parseHeld(await deps.heldCorrection(c.id))?.day === today) continue;
      const attempt = await deps.claimAttempt(c.id, daily ? today : undefined);
      if (attempt === 0) continue;
      if (attempt > FINAL_PASS_MAX_ATTEMPTS) {
        items.push({ ...base, outcome: 'ATTEMPTS_EXHAUSTED', attempt });
        continue;
      }
      if (await deps.isProtected(c.id)) {
        // An admin owns this IPO's subscription; nothing here may overwrite it, so it is done, not retried.
        // A reading held from before the lock is not the first of two after it.
        await deps.holdCorrection(c.id, `${today}|protected`);
        await deps.markDone(c.id, stage);
        items.push({ ...base, outcome: 'PROTECTED', attempt });
        continue;
      }
      const fetched = await deps.fetchFinal(c);
      if (!fetched) {
        const cause = c.bseIpoNo
          ? 'BSE bid-demand returned no usable figure'
          : 'NSE ipo-active-category returned no usable consolidated figure';
        items.push({ ...base, outcome: 'NOT_AVAILABLE', attempt, cause });
        if (attempt === FINAL_PASS_MAX_ATTEMPTS && !quiet) errors.push(`final-subscription ${c.companyName} (${c.id}): gave up after ${attempt} attempts: ${cause}`);
        continue;
      }
      const previous = stored?.total ?? null;
      const figures = { attempt, previousTotal: previous, finalTotal: fetched.totalSubscription };
      // A proven source (NSE mainboard) is held only to the close; the others to the full checks. A lower total
      // is not refused here: it waits below for a later day's reading to repeat it.
      const doubt = exchangeAnswerDoubt(fetched, c.closeDate, null, !!c.unproven);
      if (doubt) {
        items.push({ ...base, outcome: 'SUPPRESSED', ...figures, cause: doubt });
        continue;
      }
      const read = deps.asStored ? await deps.asStored(c, fetched) : fetched;
      const ruled = stored?.counts ? read : null;
      const sharesMissing = ruled ? readingGainsCounts(ruled, stored!.counts!) : !!fetched.sharesOffered && !stored?.hasShares;
      const sameTotal = !!stored && takenAfterClose(stored.at) && storedHundredths(stored.total) === storedHundredths(fetched.totalSubscription);
      const corrected = !!ruled && readingCorrectsCategory(ruled, stored!.counts!);
      const fillsBlank = !!ruled && fillsBlankCategory(ruled, stored!.counts!);
      const otherSub = !!ruled && changesSubCategory(ruled, stored!.counts!);
      const agrees = sameTotal && !sharesMissing && !corrected && !(stored!.confirmed && (fillsBlank || otherSub));
      // A Chittorgarh fill is a stand-in, so the exchange's own figure replaces it at once, lower or not.
      const lower = !!stored && !stored.chittorgarhFill && storedHundredths(fetched.totalSubscription) < storedHundredths(stored.total);
      const needsLaterDay = lower || (sameTotal && stored!.confirmed && (corrected || fillsBlank || otherSub));
      const readFigures = `${storedHundredths(fetched.totalSubscription)};${categoryFigures(read)}`;
      const held = parseHeld(await deps.heldCorrection(c.id));
      const repeats = held?.figures === readFigures;
      // Every different reading starts a new run. One with no exchange time is never the first of the two.
      if (!repeats) await deps.holdCorrection(c.id, `${today}|${fetched.exchangeTimed ? readFigures : 'untimed'}`);
      // An answer with no time of its own cannot show it is the closed book (R-PR2171 W3): ask again.
      if (!fetched.exchangeTimed && (needsLaterDay || (agrees && stage !== 'close-day'))) {
        items.push({ ...base, outcome: 'SUPPRESSED', ...figures, cause: 'the answer carries no exchange time, so it confirms nothing' });
        continue;
      }
      const differs = !!stored && !agrees && (!sameTotal || corrected || fillsBlank || otherSub);
      if (differs) await noteAnswer(deps, c.id, stored!.id, { total: fetched.totalSubscription, at: now.toISOString() });
      // A lower or a confirmed figure is never written by a reading that would blank one of its categories.
      // A higher total is: the book only grew, so it is written and the category it lacks stays blank (1.28).
      const higher = !!stored && storedHundredths(fetched.totalSubscription) > storedHundredths(stored.total);
      const blanks = !!ruled && (takesCategoryOff(ruled, stored!.counts!) || takesCategoryOff(fetched, stored!.counts!, true));
      if ((lower && !(fetched.totalSubscription > 0)) || (blanks && !agrees && (lower || (stored!.confirmed && !higher)))) {
        items.push({ ...base, outcome: 'SUPPRESSED', ...figures, cause: `the total ${fetched.totalSubscription} is zero or lacks a category the stored figure shows` });
        continue;
      }
      const repeatedFromEarlierDay = repeats && held!.day < today;
      if (needsLaterDay && !repeatedFromEarlierDay) {
        if (stage === 'close-day') await deps.markDone(c.id, stage);
        const what = lower ? `the total is below the stored ${previous}` : 'a category differs from the confirmed figure';
        items.push({ ...base, outcome: 'SUPPRESSED', ...figures, cause: `${what}; a reading on a later day must repeat it` });
        continue;
      }
      if (agrees) {
        if (stage !== 'close-day') {
          // Nothing remembered means the stored reading predates this memory, and this one agrees with it.
          if (held && !repeatedFromEarlierDay && !stored!.confirmed) {
            items.push({ ...base, outcome: 'SUPPRESSED', ...figures, cause: 'not yet repeated from an earlier day with nothing different between' });
            continue;
          }
          await deps.confirm(c, stored!.id);
        }
        // After the confirm, which rewrites the mark from what it read.
        await noteAnswer(deps, c.id, stored!.id, null);
        await deps.markDone(c.id, stage);
        items.push({ ...base, outcome: 'ALREADY_FINAL', ...figures });
        continue;
      }
      const written = lower ? await deps.persist(c.id, fetched, { lowerRepeatedAfterClose: true }) : await deps.persist(c.id, fetched);
      if (written === null) {
        items.push({ ...base, outcome: 'SUPPRESSED', ...figures, cause: 'the snapshot guard declined the write' });
        if (attempt === FINAL_PASS_MAX_ATTEMPTS && !quiet) errors.push(`final-subscription ${c.companyName} (${c.id}): write declined on every attempt (previous ${previous}, fetched ${fetched.totalSubscription})`);
        continue;
      }
      // A newly written figure is not final until a later read agrees with it. The close-day mark only
      // stops a second read the same evening.
      if (stage === 'close-day') await deps.markDone(c.id, stage);
      // Two days agreed on this reading, or counts alone were added to a confirmed figure: it is final.
      else if (needsLaterDay) {
        await deps.confirm(c, written);
        await deps.markDone(c.id, stage);
      } else if (sameTotal && stored!.confirmed) await deps.confirm(c, written);
      items.push({ ...base, outcome: 'WRITTEN', ...figures });
    } catch (error) {
      const cause = error instanceof Error ? `${error.message}${error.cause ? ` (cause: ${String(error.cause)})` : ''}` : String(error);
      items.push({ ...base, outcome: 'ERROR', cause });
      if (!quiet) errors.push(`final-subscription ${c.companyName} (${c.id}): ${cause}`);
    }
  }

  logger.info({ today, considered: candidates.length, items }, 'Final-subscription pass (OD-176): per-IPO outcomes');
  return { items, errors };
}

/** The subset of FieldProtectionService the pass needs. `isFieldProtected` returns a status object, not a boolean. */
export interface FinalPassProtection {
  isIPOLocked(ipoId: string): Promise<boolean>;
  isFieldProtected(ipoId: string, table: string, field: string): Promise<{ isProtected: boolean }>;
}

const PROTECTED_SUBSCRIPTION_FIELDS = ['totalSubscription', 'qibSubscription', 'niiSubscription', 'retailSubscription'] as const;

/** True when an admin lock or protection on any headline subscription field covers the IPO. */
export async function isSubscriptionWriteProtected(protection: FinalPassProtection, ipoId: string): Promise<boolean> {
  if (await protection.isIPOLocked(ipoId)) return true;
  for (const field of PROTECTED_SUBSCRIPTION_FIELDS) {
    if ((await protection.isFieldProtected(ipoId, 'subscriptions', field)).isProtected) return true;
  }
  return false;
}

/** The Redis surface the pass's once-only state needs; ioredis satisfies it. */
export interface FinalPassRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  /** SET key NX EX seconds; true when this caller took it. */
  setIfAbsent(key: string, seconds: number): Promise<boolean>;
}

export function finalPassDoneKey(ipoId: string, stage: FinalPassStage): string {
  // A late "shares" mark says what one reader could find, so a newer reader asks again.
  const reader = stage === 'shares' ? `:reader${FINAL_SUBSCRIPTION_READER_VERSION}` : '';
  return `subscription:final:done:${stage}${reader}:${ipoId}`;
}

export function finalPassHeldKey(ipoId: string): string {
  return `subscription:final:held:${ipoId}`;
}

export function finalPassSpacingKey(ipoId: string): string {
  return `subscription:final:spacing:${ipoId}`;
}

export function finalPassAttemptsKey(ipoId: string, day?: string): string {
  return `subscription:final:attempts:reader${FINAL_SUBSCRIPTION_READER_VERSION}:${ipoId}${day ? `:${day}` : ''}`;
}

export interface FinalPassProductionPorts {
  db: NodePgDatabase<typeof schema>;
  redis: FinalPassRedis;
  fetchFinal: FinalPassDeps['fetchFinal'];
  latest: FinalPassDeps['latest'];
  confirm: FinalPassDeps['confirm'];
  persist: FinalPassDeps['persist'];
  asStored?: FinalPassDeps['asStored'];
  isProtected: FinalPassDeps['isProtected'];
}

/**
 * Wires the pure pass to the real database and Redis. Redis is the once-only memory; when it
 * cannot be read or written the call throws, so an unreadable "done" marker means the pass
 * stops for that IPO (logged with its cause) instead of hammering the exchange every wake.
 */
export function buildFinalSubscriptionPassDeps(ports: FinalPassProductionPorts): FinalPassDeps {
  const { db, redis } = ports;
  return {
    loadCandidates: async (fromIso, toIso) => {
      const rows = await db
        .select({
          id: schema.ipos.id,
          companyName: schema.ipos.companyName,
          symbol: schema.ipos.symbol,
          closeDate: schema.ipos.closeDate,
          segment: schema.ipos.segment,
          listingExchanges: schema.ipos.listingExchanges,
        })
        .from(schema.ipos)
        .where(
          and(
            inArray(schema.ipos.status, ['OPEN', 'CLOSED', 'LISTED']),
            eq(schema.ipos.offeringType, 'IPO'),
            isNotNull(schema.ipos.closeDate),
            gte(schema.ipos.closeDate, fromIso),
            lte(schema.ipos.closeDate, toIso)
          )
        );
      const isBseOnly = (r: (typeof rows)[number]) => !!r.listingExchanges?.includes('BSE') && !r.listingExchanges.includes('NSE');
      const bseIds = rows.filter(isBseOnly).map((r) => r.id);
      const keys = bseIds.length
        ? await db
            .select({ ipoId: schema.ipoSourceKeys.ipoId, keyValue: schema.ipoSourceKeys.keyValue })
            .from(schema.ipoSourceKeys)
            .where(
              and(
                inArray(schema.ipoSourceKeys.ipoId, bseIds),
                eq(schema.ipoSourceKeys.keyType, 'BSE_IPO_NO'),
                eq(schema.ipoSourceKeys.state, 'ACTIVE')
              )
            )
        : [];

      return rows.flatMap((r): FinalPassCandidate[] => {
        if (!r.closeDate) return [];
        const base = { id: r.id, companyName: r.companyName, closeDate: r.closeDate };
        if (isBseOnly(r)) {
          // Two live issue numbers would be a guess between two offerings.
          const own = keys.filter((k) => k.ipoId === r.id);
          const bseIpoNo = own.length === 1 ? Number(own[0].keyValue) : NaN;
          return Number.isInteger(bseIpoNo) && bseIpoNo > 0 ? [{ ...base, symbol: '', bseIpoNo, unproven: true }] : [];
        }
        if (!r.symbol) return [];
        if (r.segment === 'MAINBOARD') return [{ ...base, symbol: r.symbol }];
        return r.listingExchanges?.includes('NSE') ? [{ ...base, symbol: r.symbol, unproven: true }] : [];
      });
    },
    isDone: async (ipoId, stage) => (await redis.get(finalPassDoneKey(ipoId, stage))) !== null,
    claimAttempt: async (ipoId, day) => {
      if (!(await redis.setIfAbsent(finalPassSpacingKey(ipoId), FINAL_PASS_ATTEMPT_SPACING_SECONDS))) return 0;
      const key = finalPassAttemptsKey(ipoId, day);
      const n = await redis.incr(key);
      if (n === 1) await redis.expire(key, ATTEMPTS_TTL_SECONDS);
      return n;
    },
    markDone: async (ipoId, stage) => {
      await redis.set(finalPassDoneKey(ipoId, stage), new Date().toISOString(), 'EX', DONE_TTL_SECONDS);
    },
    heldCorrection: async (ipoId) => (await redis.get(finalPassHeldKey(ipoId))) || null,
    holdCorrection: async (ipoId, held) => {
      await redis.set(finalPassHeldKey(ipoId), held ?? '', 'EX', DONE_TTL_SECONDS);
    },
    noteExchangeAnswer: async (ipoId, snapshotId, answer) => {
      const lineage = schema.fieldSources.dataLineage;
      await db
        .update(schema.fieldSources)
        .set({
          dataLineage: answer
            ? sql`${lineage}::jsonb || ${JSON.stringify({ exchangeDiffers: { ...answer, snapshotId } })}::jsonb`
            : sql`${lineage}::jsonb - 'exchangeDiffers'`,
        })
        .where(
          and(
            eq(schema.fieldSources.ipoId, ipoId),
            eq(schema.fieldSources.tableName, 'subscriptions'),
            eq(schema.fieldSources.fieldName, 'totalSubscription'),
            sql`${lineage}->>'snapshotId' = ${snapshotId}`
          )
        );
    },
    fetchFinal: ports.fetchFinal,
    latest: ports.latest,
    confirm: ports.confirm,
    persist: ports.persist,
    asStored: ports.asStored,
    isProtected: ports.isProtected,
  };
}
