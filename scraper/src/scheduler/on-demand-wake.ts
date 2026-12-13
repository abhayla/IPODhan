/**
 * On-demand wake (owner, 2026-12-13): while a fix is being proven on staging, a cycle is started
 * when the work is ready, not at the next slot. A wake outside a slot normally does nothing,
 * because every data-job step is gated by a "last ran" stamp in Redis (OD-19 slots, the 24h
 * aggregator cadence, the 22:00 closed-IPO boundary). An on-demand wake clears the stamps of ITS
 * job before the cycle reads them, so each gate answers "due" exactly once; the cycle then stamps
 * them again as usual and the scheduled cadence carries on unchanged.
 *
 * It also marks the run as on-demand (setOnDemandRunStart), which opens the per-row gates for this
 * one cycle (OD-178, owner's standing go-ahead of 2026-12-12 on Claude's recommendation): a document
 * or plan row already tried in the current slot is tried once more, a row this run has already tried
 * is not tried twice, and the weekend / holiday rule for closed and listed IPOs does not apply.
 * NOT opened: OD-56 (a LISTED IPO's open document row is attempted once per stage), attempt caps,
 * and "an unchanged document is not re-read".
 *
 * Staging only. Production keeps its slots: a prod wake with the variable set is refused and runs
 * as an ordinary wake. Started by .github/workflows/scraper-run-now.yml.
 */
import { setOnDemandRunStart } from '@ipodhan/shared/scheduler/data-job-slots';
import logger from '../utils/logger.js';

export const ON_DEMAND_ENV = 'SCRAPER_ON_DEMAND';

/** The stamps each job's gates read (index.ts constants; the unit test keeps the two in step). */
export const ON_DEMAND_STAMP_KEYS: Readonly<Record<string, readonly string[]>> = {
  data: [
    'due-step:last-discovery',
    'due-step:last-document-cycle',
    'scheduler:last-run:due-step-aggregators',
    'scheduler:last-run:due-step-issue-type-fill',
  ],
  // The closed job READS 'catch-up-cadence:closed-ipo-job' (index.ts) but its stamp is WRITTEN under
  // 'scheduler:last-run:' (catch-up-cadence.ts), so today it is due on every closed wake. Both are
  // cleared, so an on-demand closed wake stays due once that mismatch is fixed.
  closed: ['scheduler:last-run:closed-ipo-job', 'catch-up-cadence:closed-ipo-job'],
};

export interface OnDemandRedis {
  del(...keys: string[]): Promise<unknown>;
}

export type OnDemandOutcome =
  | { cleared: true; keys: readonly string[] }
  | { cleared: false; reason: 'not_requested' | 'not_staging' | 'job_has_no_stamps' | 'redis_failed' };

export async function clearStampsForOnDemandWake(
  redis: OnDemandRedis,
  job: string,
  env: Record<string, string | undefined> = process.env,
  now: Date = new Date()
): Promise<OnDemandOutcome> {
  if (env[ON_DEMAND_ENV] !== '1') return { cleared: false, reason: 'not_requested' };
  if (env.DEPLOY_SLOT !== 'staging') {
    logger.warn({ job, slot: env.DEPLOY_SLOT ?? null }, 'On-demand wake REFUSED: only the staging slot runs outside its slots; this wake runs as a scheduled one');
    return { cleared: false, reason: 'not_staging' };
  }
  const keys = ON_DEMAND_STAMP_KEYS[job];
  if (!keys) {
    logger.info({ job }, 'On-demand wake: this job has no slot stamp, it runs on every wake already');
    return { cleared: false, reason: 'job_has_no_stamps' };
  }
  try {
    await redis.del(...keys);
  } catch (error) {
    logger.warn({ job, keys, error: error instanceof Error ? error.message : String(error) }, 'On-demand wake: clearing the slot stamps failed; this wake runs as a scheduled one');
    return { cleared: false, reason: 'redis_failed' };
  }
  setOnDemandRunStart(now);
  logger.info({ job, keys, onDemandRunStart: now.toISOString() }, 'On-demand wake: slot stamps cleared, this job runs now; rows tried before this moment are tried once more');
  return { cleared: true, keys };
}
