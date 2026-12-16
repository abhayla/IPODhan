import { isDataJobDue } from '@ipodhan/shared/scheduler/data-job-slots';

/**
 * Redis key holding the ISO time of the data-job slot at which the Chittorgarh list scrape last succeeded.
 * Own key (not the 24 h aggregator key): the list scrape is the step that creates a brand-new UPCOMING or OPEN
 * row, so it follows the data job's slots (spec 2.1, OD-19) instead of a once-a-day timer (E-aggregator-cadence).
 */
export const CHITTORGARH_LIST_LAST_RUN_KEY = 'due-step:chittorgarh-list-last-run';

/** Due when a data-job slot has begun since the last successful run (never "N minutes passed"). */
export function isChittorgarhListDue(now: Date, lastRunAt: Date | null): boolean {
  return isDataJobDue(now, lastRunAt);
}

/** Parses the stored stamp; anything unreadable counts as never run (fail open, as the discovery stamp does). */
export function parseChittorgarhListStamp(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
