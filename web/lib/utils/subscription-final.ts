import { biddingCutoffMs } from '@ipodhan/shared/utils/bidding-cutoff';

/**
 * May a stored subscription reading be called final? Only when it was taken at or after the end of
 * bidding on the close day. A reading from before that (or with no close date) is just a reading.
 */
export function isReadingAfterClose(
  readingAt: Date | string | null | undefined,
  closeDate: Date | string | null | undefined,
): boolean {
  if (!readingAt || !closeDate) return false;
  const day = closeDate instanceof Date ? closeDate.toISOString() : closeDate;
  return new Date(readingAt).getTime() >= biddingCutoffMs(day);
}
