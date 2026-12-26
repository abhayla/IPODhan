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

/** IPO ids named for a re-read; `scripts/reread-one-ipo.ts` adds them, one finished read removes them. */
export const REREAD_REQUEST_KEY = 'reread:requested';
const REQUEST_TTL_SECONDS = 7 * 86_400;

export interface RereadRequest {
  /** When it was named (epoch ms): each IPO's week is its own. */
  at: number;
  /** Document ids still to be read: what the reads so far set out to read and did not finish. */
  owed: string[];
  reason?: string;
}

type RequestStore = {
  hset: (key: string, field: string, value: string) => Promise<unknown>;
  hget: (key: string, field: string) => Promise<string | null>;
  hgetall: (key: string) => Promise<Record<string, string>>;
  hdel: (key: string, field: string) => Promise<unknown>;
  expire: (key: string, seconds: number) => Promise<unknown>;
};

function parseRequest(raw: string | null | undefined, now: number): RereadRequest | null {
  if (!raw) return null;
  const request = JSON.parse(raw) as RereadRequest;
  return now - request.at < REQUEST_TTL_SECONDS * 1000 ? request : null;
}

async function saveRequest(redis: Pick<RequestStore, 'hset' | 'expire'>, ipoId: string, request: RereadRequest): Promise<void> {
  await redis.hset(REREAD_REQUEST_KEY, ipoId, JSON.stringify(request));
  await redis.expire(REREAD_REQUEST_KEY, REQUEST_TTL_SECONDS);
}

export async function requestReread(
  redis: Pick<RequestStore, 'hset' | 'expire'>,
  ipoId: string,
  now: number = Date.now()
): Promise<void> {
  await saveRequest(redis, ipoId, { at: now, owed: [] });
}

export async function readRereadRequest(
  redis: Pick<RequestStore, 'hget'>,
  ipoId: string,
  now: number = Date.now()
): Promise<RereadRequest | null> {
  return parseRequest(await redis.hget(REREAD_REQUEST_KEY, ipoId), now);
}

/**
 * After a read of a named IPO: `targets` are the already read documents it set out to read again,
 * `completed` every document it finished. Nothing left owed removes the request; otherwise it is kept
 * with why. A read that had nothing to do (the file is not back yet) leaves it as it is.
 */
export async function settleRereadRequest(
  redis: Pick<RequestStore, 'hget' | 'hset' | 'hdel' | 'expire'>,
  ipoId: string,
  targets: string[],
  completed: string[],
  reasons: () => Promise<Map<string, string>>,
  now: number = Date.now()
): Promise<void> {
  const request = await readRereadRequest(redis, ipoId, now);
  if (!request) return;
  const wanted = [...new Set([...request.owed, ...targets])];
  if (wanted.length === 0) return;
  const done = new Set(completed);
  const owed = wanted.filter((id) => !done.has(id));
  if (owed.length === 0) {
    await redis.hdel(REREAD_REQUEST_KEY, ipoId);
    logger.info({ ipoId, documents: wanted.length }, 'Named re-read finished: the request is removed');
    return;
  }
  const why = await reasons();
  const reason = owed.map((id) => `${id}: ${why.get(id) ?? 'not read yet'}`).join('; ').slice(0, 1000);
  await saveRequest(redis, ipoId, { at: request.at, owed, reason });
}

/** A Redis failure reads as "nothing named": the window rule still stands. */
export async function loadRequestedRereads(
  redis: Pick<RequestStore, 'hgetall'>,
  now: number = Date.now()
): Promise<Set<string>> {
  try {
    const all = await redis.hgetall(REREAD_REQUEST_KEY);
    return new Set(Object.keys(all).filter((id) => parseRequest(all[id], now) !== null));
  } catch (error) {
    logger.warn(
      { cause: error instanceof Error ? error.message : String(error) },
      'Named re-read requests could not be read (non-fatal): only the re-read window applies'
    );
    return new Set();
  }
}
