/**
 * OD-344 floor check: the nightly read of linked final documents has no other alarm, so a stopped cron, a lock
 * that is never free or a switched-off reader would leave the pages blank with no error anywhere.
 * Stalled = documents are queued and no night has taken one for three nights.
 */
import { notifyOwner } from './owner-notify.js';
import logger from '../utils/logger.js';

export const LINKED_DOC_STALL_LIMIT_MS = 72 * 60 * 60_000;
const PROGRESS_KEY = 'linked-final-doc-backfill:progress';
const PROGRESS_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface ProgressStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

export async function recordLinkedDocProgress(redis: ProgressStore, now: Date): Promise<void> {
  await redis.set(PROGRESS_KEY, String(now.getTime()), 'EX', PROGRESS_TTL_SECONDS);
}

export async function checkLinkedFinalDocStall(deps: {
  enabled: boolean;
  redis: ProgressStore;
  now: Date;
  countQueued: () => Promise<number>;
}): Promise<'off' | 'empty' | 'ok' | 'stalled'> {
  if (!deps.enabled) return 'off';
  const queued = await deps.countQueued();
  if (queued === 0) {
    await deps.redis.del(PROGRESS_KEY);
    return 'empty';
  }
  const last = Number(await deps.redis.get(PROGRESS_KEY));
  if (!last) {
    // First sight of this queue: the clock starts now.
    await recordLinkedDocProgress(deps.redis, deps.now);
    return 'ok';
  }
  if (deps.now.getTime() - last <= LINKED_DOC_STALL_LIMIT_MS) return 'ok';
  notifyOwner('P2', 'Nightly read of linked final documents has stopped', {
    body: `${queued} IPOs have a linked prospectus or RHP waiting and no night has taken one for 3 days. Check the --job=closed wake, ENABLE_FILING_AUTO_PERSIST and the extraction lock.`,
    type: 'linked-final-doc-stall',
    dedupeKey: `linked-final-doc-stall:${deps.now.toISOString().slice(0, 10)}`,
  });
  logger.error({ queued, hoursSinceProgress: Math.round((deps.now.getTime() - last) / 3_600_000) }, 'Linked final documents (OD-344): stalled');
  return 'stalled';
}
