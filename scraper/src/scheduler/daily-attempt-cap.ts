// A step that stamps its cadence only on success retries on every 30-minute wake while it keeps failing
// (OD-187, tracker B11). For the closed-row reconcile that is a 40-page read of a third party each time. This
// caps the attempts per IST day; the cap is a reading, never a silent skip: the caller logs the refusal.
import type Redis from 'ioredis';
import { logger } from '../utils/logger.js';

const KEY_PREFIX = 'attempt-cap:';
const ONE_DAY_SECONDS = 26 * 3600;

/**
 * True when this attempt may run. Redis down: fail open (the step runs), exactly as the cadence check does.
 *
 * `minGapSeconds` spaces the attempts: a failing step is retried at most once per gap, so the day's cap is spread
 * over the day instead of being spent back to back at consecutive 30-minute wakes (E-wf-retry-burst). A refusal for
 * the gap does not use up an attempt. `reason` says which limit refused, so the caller logs it.
 */
export async function reserveDailyAttempt(
  redis: Redis,
  step: string,
  istDay: string,
  maxAttempts: number,
  minGapSeconds = 0,
): Promise<{ allowed: boolean; attempt: number; reason?: 'cap' | 'gap' }> {
  const key = `${KEY_PREFIX}${step}:${istDay}`;
  try {
    if (minGapSeconds > 0) {
      const gapOk = await redis.set(`${KEY_PREFIX}gap:${step}`, '1', 'EX', minGapSeconds, 'NX');
      if (gapOk === null) return { allowed: false, attempt: 0, reason: 'gap' };
    }
    const attempt = await redis.incr(key);
    if (attempt === 1) await redis.expire(key, ONE_DAY_SECONDS);
    return attempt <= maxAttempts ? { allowed: true, attempt } : { allowed: false, attempt, reason: 'cap' };
  } catch (error) {
    logger.warn({ step, error: error instanceof Error ? error.message : String(error) }, '[attempt-cap] Redis unavailable - failing open (running this cycle)');
    return { allowed: true, attempt: 0 };
  }
}
