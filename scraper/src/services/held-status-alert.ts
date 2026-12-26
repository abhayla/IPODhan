/**
 * A status an admin set stays until the admin releases it. When the dates no longer support it, a
 * forgotten lock would mislead readers, so the owner is told: once per IPO per IST day.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { logger } from '../utils/logger.js';
import { editorLink } from './admin-alerts.js';
import { redisClaims } from './live-slot-miss-monitor.js';
import { sendOwnerAlert } from './owner-notify.js';

export interface HeldStatusContradiction {
  id: string;
  slug: string;
  companyName: string;
  held: string;
  byDates: string;
  wholeIpo?: boolean;
}

export interface HeldStatusAlertDeps {
  env: string;
  now?: Date;
  isClaimed: (key: string) => Promise<boolean>;
  claim: (key: string) => Promise<void>;
  send: typeof sendOwnerAlert;
}

async function defaultDeps(): Promise<HeldStatusAlertDeps> {
  const { getRedisClient } = await import('@ipodhan/shared');
  return { env: process.env.DEPLOY_SLOT ?? 'unknown-env', send: sendOwnerAlert, ...redisClaims(getRedisClient() as never) };
}

/** `result` is the status-update endpoint's data. Never throws. */
export async function alertHeldStatusContradictions(result: unknown, deps?: HeldStatusAlertDeps): Promise<number> {
  const held = (result as { heldContradictions?: HeldStatusContradiction[] } | undefined)?.heldContradictions ?? [];
  if (held.length === 0) return 0;
  let sent = 0;
  try {
    const d = deps ?? (await defaultDeps());
    for (const h of held) {
      const key = `held-status:${d.env}:${h.id}:${istDayIso(d.now ?? new Date())}`;
      if (await d.isClaimed(key)) continue;
      const out = await d.send('P1', `[${d.env}] Locked status contradicts the dates: ${h.companyName}`, {
        body: `${h.companyName} (${h.slug}) is held at ${h.held}${h.wholeIpo ? ' because the whole IPO is locked' : ''}; the dates say ${h.byDates}. It stays ${h.held} until the lock is released.\nEdit: ${editorLink(h.slug, h.wholeIpo ? undefined : 'status')}`,
        type: 'held-status-contradicts-dates',
        dedupeKey: key,
      });
      if (!out.sent) {
        logger.warn({ slug: h.slug, reason: out.reason }, 'Held-status alert not sent; retried on the next cycle');
        continue;
      }
      await d.claim(key);
      sent++;
    }
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message : String(error), held: held.map((h) => h.slug) }, 'Held-status alert failed (non-fatal)');
  }
  return sent;
}
