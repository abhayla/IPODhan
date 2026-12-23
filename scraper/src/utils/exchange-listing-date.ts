/**
 * An exchange's listing date belongs to THIS issue only when it follows the issue's close. NSE's
 * `metaInfo.listingDate` is the SYMBOL's first listing (years old on an FPO or rights issue), and BSE's
 * `Listing/w` also carries relistings; outside the window the answer is "none", never a guess.
 * Listing is T+3 working days; 30 calendar days allows a delayed one.
 *
 * Both exchanges wait for the listing day (IST): a scheduled date can still be postponed, the answer
 * settles the plan row, and a passed listing date makes the IPO LISTED, which does not go back.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';

const MAX_DAYS_AFTER_CLOSE = 30;

export function listingDateForIssue(listingIso: string | null | undefined, closeDate: unknown, now: Date = new Date()): string | null {
  const close = typeof closeDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(closeDate) ? closeDate.slice(0, 10) : null;
  if (!close || !listingIso || !/^\d{4}-\d{2}-\d{2}$/.test(listingIso)) return null;
  const days = (Date.parse(`${listingIso}T00:00:00Z`) - Date.parse(`${close}T00:00:00Z`)) / 86_400_000;
  return days > 0 && days <= MAX_DAYS_AFTER_CLOSE && listingIso <= istDayIso(now) ? listingIso : null;
}
