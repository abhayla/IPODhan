/**
 * D177 (Abhay, 26 Dec 2026): after a reader change, only IPOs that are open, upcoming or closed in the
 * last 7 days (India date) are read again on their own. Older IPOs keep their old reader version, so a
 * later consolidated scan finds them; one of them can be named for a re-read when a value is known wrong.
 * Replaces D160's "only the affected documents" (spec docs/modules/document-reading-spec.md).
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import logger from '../utils/logger.js';

export const REREAD_WINDOW_DAYS_AFTER_CLOSE = 7;

export function inRereadWindow(
  ipo: { status?: string | null; closeDate?: Date | string | null },
  now: Date
): boolean {
  const status = String(ipo.status ?? '').toUpperCase();
  if (status === 'WITHDRAWN' || status === 'POSTPONED') return false;
  const close = ipo.closeDate ? new Date(ipo.closeDate) : null;
  if (!close || !Number.isFinite(close.getTime())) return status === 'UPCOMING' || status === 'OPEN';
  return istDayIso(close) >= istDayIso(new Date(now.getTime() - REREAD_WINDOW_DAYS_AFTER_CLOSE * 86_400_000));
}

/** IPO ids named for a re-read; `scripts/reread-one-ipo.ts` adds them. */
export const REREAD_REQUEST_KEY = 'reread:requested';
const REQUEST_TTL_SECONDS = 7 * 86_400;

export async function requestReread(
  redis: { sadd: (key: string, id: string) => Promise<unknown>; expire: (key: string, seconds: number) => Promise<unknown> },
  ipoId: string
): Promise<void> {
  await redis.sadd(REREAD_REQUEST_KEY, ipoId);
  await redis.expire(REREAD_REQUEST_KEY, REQUEST_TTL_SECONDS);
}

/** A Redis failure reads as "nothing named": the window rule still stands. */
export async function loadRequestedRereads(redis: { smembers: (key: string) => Promise<string[]> }): Promise<Set<string>> {
  try {
    return new Set(await redis.smembers(REREAD_REQUEST_KEY));
  } catch (error) {
    logger.warn(
      { cause: error instanceof Error ? error.message : String(error) },
      'Named re-read requests could not be read (non-fatal): only the re-read window applies'
    );
    return new Set();
  }
}
