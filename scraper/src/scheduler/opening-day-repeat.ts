/**
 * Requirement 1.7 / D213: the opening-day check is woken every 15 minutes until it
 * works, never at or after 14:00 IST (the data job takes over then). Cron only
 * supplies the wakes (scripts/deploy-linux.sh); this decides whether one does work.
 *
 * "Worked" = both exchange lists read and no IPO opening today failed to save.
 * `deferred` (BSE-only newcomer, NSE row with no segment), `held` and `skipped`
 * rows do not keep it repeating: another run of this job cannot save them.
 */
import type { OpeningDaySummary } from './opening-day-discovery.js';

export const OPENING_DAY_LAST_RUN_BEFORE_IST_MINUTES = 14 * 60;
/** A list that has not answered by now counts as not read, so a 13:52 wake frees the heavy lock before 14:00. */
export const OPENING_DAY_LIST_TIMEOUT_MS = 90_000;
const DONE_TTL_SECONDS = 36 * 60 * 60;
const IST_OFFSET_MS = 330 * 60_000;

export const openingDayDoneKey = (todayIso: string): string => `scraper:opening-day:done:${todayIso}`;

interface MarkerStore {
  get: (key: string) => Promise<string | null>;
  set: (key: string, value: string, mode: 'EX', seconds: number) => Promise<unknown>;
}

export type OpeningDaySkip = 'after-14:00' | 'already-done';

export function boundedListRead<T>(read: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${OPENING_DAY_LIST_TIMEOUT_MS / 1000} s`)), OPENING_DAY_LIST_TIMEOUT_MS);
  });
  return Promise.race([read(), timeout]).finally(() => clearTimeout(timer));
}

/** Fails open: an unreadable marker costs one extra read of the two lists. */
export async function openingDaySkipReason(store: MarkerStore, todayIso: string, now: Date): Promise<OpeningDaySkip | null> {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  if (ist.getUTCHours() * 60 + ist.getUTCMinutes() >= OPENING_DAY_LAST_RUN_BEFORE_IST_MINUTES) return 'after-14:00';
  try {
    return (await store.get(openingDayDoneKey(todayIso))) ? 'already-done' : null;
  } catch {
    return null;
  }
}

export function openingDayCheckWorked(summary: Pick<OpeningDaySummary, 'failures' | 'written'>): boolean {
  return summary.failures.length === 0 && !summary.written.some((w) => w.outcome === 'failed');
}

/** Returns false when the day is not marked, so the next wake runs again. */
export async function markOpeningDayDone(store: MarkerStore, summary: OpeningDaySummary): Promise<boolean> {
  if (!openingDayCheckWorked(summary)) return false;
  try {
    await store.set(openingDayDoneKey(summary.todayIso), new Date().toISOString(), 'EX', DONE_TTL_SECONDS);
    return true;
  } catch {
    return false;
  }
}
