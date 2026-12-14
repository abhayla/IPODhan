// A step that stamps its cadence only on success retries on every 30-minute wake while it keeps failing
// (OD-187, tracker B11). For the closed-row reconcile that is a 40-page read of a third party each time. This
// caps the attempts per IST day; the cap is a reading, never a silent skip: the caller logs the refusal.
import type Redis from 'ioredis';
import { logger } from '../utils/logger.js';

const KEY_PREFIX = 'attempt-cap:';
const ONE_DAY_SECONDS = 26 * 3600;

/** True when this attempt may run. Redis down: fail open (the step runs), exactly as the cadence check does. */
export async function reserveDailyAttempt(redis: Redis, step: string, istDay: string, maxAttempts: number): Promise<{ allowed: boolean; attempt: number }> {
  const key = `${KEY_PREFIX}${step}:${istDay}`;
  try {
    const attempt = await redis.incr(key);
    if (attempt === 1) await redis.expire(key, ONE_DAY_SECONDS);
    return { allowed: attempt <= maxAttempts, attempt };
  } catch (error) {
    logger.warn({ step, error: error instanceof Error ? error.message : String(error) }, '[attempt-cap] Redis unavailable - failing open (running this cycle)');
    return { allowed: true, attempt: 0 };
  }
}
