/**
 * Workflow 1 requirement 1.15: a job that never started is noticed. A job's due time (slot) is judged once
 * its NEXT slot has passed, and it is missed when no run started at or after it: a late or made-up run is
 * silent. The instant alert looks at the latest judged slot only, which a later run of a frequent job clears; the
 * 09:00 digest passes `since` and gets every slot judged after it, each needing its own run before the next slot,
 * so a miss is not forgotten once the job recovers. A once-a-day job must have run BEFORE that next slot, or the next day's own run would clear the miss
 * before the 09:00 digest reads it. The result is a `JobFailure`, so it goes out on the requirement 1.14 route (job-failure-alerts.ts):
 * same once-per-job-per-IST-day key, same split between an instant alert and a 09:00 digest line.
 *
 * WHO LOOKS. The data wake (before the digest) and the live wake, so either notices the other. If the whole
 * box is down neither runs; this check cannot see that.
 */
import { and, gte, like, sql } from 'drizzle-orm';
import { db } from '@ipodhan/shared';
import { scraperSteps } from '@ipodhan/shared/db/schema';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { defaultHolidayLookup, weekendGateReason } from './document-cycle-calendar-gate.js';

const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Cron start and database clock are not the same instant. */
const GRACE_MS = 2 * MINUTE_MS;
/** A run still 'running' is taken to hold its lock at most this long (the wake ceiling). */
const RUN_CEILING_MS = 2 * 60 * MINUTE_MS;
/** Long enough to see the last price slot before a long weekend. */
const LOOKBACK_DAYS = 8;
/** A deploy holds the locks and leaves no record until the data run it starts at its end. */
const DEPLOY_WINDOW_MS = 60 * MINUTE_MS;
/** Withdrawal check: due 24 h after its last run, missed when the slot after that has passed too. */
const WITHDRAWAL_MISSED_AFTER_MS = 2 * DAY_MS;

export type TimedJob = 'data' | 'live' | 'opening' | 'closed' | 'price';

const every = (from: number, to: number, ...minutes: number[]): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i).flatMap((h) => minutes.map((m) => h * 60 + m));
const at = (hour: number, minute: number): number => hour * 60 + minute;

/**
 * Minutes after IST midnight at which each job is due, per server slot. The crontab lines in
 * scripts/deploy-linux.sh are the source; job-absence-monitor.test.ts fails if the two differ.
 * `closed` is due once a night at 22:00 (its other wakes only make up a missed run), and `price` lists the
 * wakes inside market hours (09:15-15:30).
 */
export const JOB_TIMETABLE: Record<'prod' | 'staging', Record<TimedJob, number[]>> = {
  prod: {
    data: every(0, 23, 0, 30),
    live: every(0, 23, 5, 35),
    opening: [at(9, 45)],
    closed: [at(22, 0)],
    price: [...every(9, 14, 14, 29, 44, 59).filter((m) => m >= at(9, 15)), at(15, 14), at(15, 30)],
  },
  staging: {
    data: every(0, 23, 15, 45),
    live: every(0, 23, 20, 50),
    opening: [at(9, 40)],
    closed: [at(22, 0)],
    price: [...every(9, 14, 12, 27, 42, 57).filter((m) => m >= at(9, 15)), at(15, 12), at(15, 30)],
  },
};

/**
 * Later wakes of the same day's job (requirement 1.7: every 15 minutes until it works, last before 14:00).
 * Never a due time of their own, so one that was not needed is never a miss; a run on any of them does the day.
 */
export const JOB_REPEAT_SLOTS: Record<'prod' | 'staging', Partial<Record<TimedJob, number[]>>> = {
  prod: { opening: [at(9, 52), ...every(10, 13, 7, 22, 37, 52)] },
  staging: { opening: [at(9, 55), ...every(10, 13, 2, 17, 32, 47)] },
};

/** No work on weekends and NSE holidays, so no alert then. */
const TRADING_DAY_JOBS: ReadonlySet<TimedJob> = new Set(['opening', 'price']);
/**
 * The wrapper skips a wake while its lock is held, and a skipped wake records nothing. A run holding the
 * same lock at the slot therefore explains it, for the frequent jobs that get another chance within minutes.
 * The once-a-day jobs get no such excuse: a lost slot there is lost for the day.
 */
const LOCK_PEERS: Partial<Record<TimedJob, readonly string[]>> = {
  data: ['data', 'closed', 'opening'],
  live: ['live', 'price'],
  price: ['live', 'price'],
};

export interface JobRunRow {
  job: string;
  startedAt: Date;
  status: string;
  reason: string | null;
  durationMs: number;
  trigger: string | null;
}

export interface MissedRun {
  job: string;
  /** When it became a miss: the next slot. */
  at: Date;
  /** The slot that got no run. */
  dueAt: Date;
}

export interface JobAbsenceInput {
  now: Date;
  env: string;
  /** Job records of the last LOOKBACK_DAYS days. */
  runs: JobRunRow[];
  /** The first job record ever kept: nothing before it can be judged. */
  recordStart: Date | null;
  isEnabled(job: string): boolean;
  isHoliday(dateIso: string): Promise<boolean>;
  /** Set by the digest: judge every slot that became judgeable after this instant, not only the latest. */
  since?: Date;
}

/** A run that stood down because a lock was held did not do the job. */
const didRun = (r: JobRunRow): boolean => !(r.status === 'skipped' && /\bheld\b|still holds/.test(r.reason ?? ''));

const heldAt = (r: JobRunRow, instant: Date, now: Date): boolean => {
  const start = r.startedAt.getTime();
  const end = r.status === 'running' ? Math.min(now.getTime(), start + RUN_CEILING_MS) : start + r.durationMs;
  return r.status !== 'skipped' && start <= instant.getTime() && end >= instant.getTime();
};

/** The job's slots of the last LOOKBACK_DAYS days and today, oldest first. */
async function slotsOf(job: TimedJob, env: 'prod' | 'staging', input: JobAbsenceInput): Promise<Date[]> {
  const today = Math.floor((input.now.getTime() + IST_OFFSET_MS) / DAY_MS);
  const slots: Date[] = [];
  for (let day = today - LOOKBACK_DAYS; day <= today; day++) {
    const midnight = day * DAY_MS - IST_OFFSET_MS;
    if (TRADING_DAY_JOBS.has(job)) {
      const noon = new Date(midnight + DAY_MS / 2);
      if (weekendGateReason(noon) || (await input.isHoliday(istDayIso(noon)))) continue;
    }
    for (const minute of JOB_TIMETABLE[env][job]) slots.push(new Date(midnight + minute * MINUTE_MS));
  }
  return slots;
}

/** Slots whose next slot has passed, oldest first. The opening-day cron line fires daily, so its next is +24 h. */
function judgedSlots(job: TimedJob, slots: Date[], now: Date): Array<{ dueAt: Date; at: Date }> {
  return slots.flatMap((dueAt, i) => {
    const next = job === 'opening' ? new Date(dueAt.getTime() + DAY_MS) : slots[i + 1];
    return next && next.getTime() + GRACE_MS <= now.getTime() ? [{ dueAt, at: next }] : []; // app-clock-ok: a timetable slot, not a stamp; GRACE_MS covers clock skew
  });
}

export async function findMissedRuns(input: JobAbsenceInput): Promise<MissedRun[]> {
  const { now, env, runs, recordStart, since } = input;
  if ((env !== 'prod' && env !== 'staging') || !recordStart) return [];
  const missed: MissedRun[] = [];

  for (const job of Object.keys(JOB_TIMETABLE[env]) as TimedJob[]) {
    if (!input.isEnabled(job)) continue;
    const judged = judgedSlots(job, await slotsOf(job, env, input), now);
    // A slot is judgeable from `at + GRACE_MS`, so this is exactly what the run at `since` could not yet see.
    const wanted = since ? judged.filter((s) => s.at.getTime() + GRACE_MS > since.getTime()) : judged.slice(-1);
    const peers = LOCK_PEERS[job];
    for (const slot of wanted) {
      if (slot.dueAt < recordStart) continue;
      const from = slot.dueAt.getTime() - GRACE_MS;
      const until = peers && !since ? Infinity : slot.at.getTime() - GRACE_MS;
      if (runs.some((r) => r.job === job && didRun(r) && r.startedAt.getTime() >= from && r.startedAt.getTime() < until)) continue;
      if (peers) {
        if (runs.some((r) => peers.includes(r.job) && heldAt(r, slot.dueAt, now))) continue;
        const afterSlot = (r: JobRunRow) => r.startedAt.getTime() - slot.dueAt.getTime();
        if (runs.some((r) => r.trigger === 'deploy' && afterSlot(r) >= 0 && afterSlot(r) <= DEPLOY_WINDOW_MS)) continue;
      }
      missed.push({ job, ...slot });
    }
  }

  if (input.isEnabled('withdrawal')) {
    const last = Math.max(recordStart.getTime(), ...runs.filter((r) => r.job === 'withdrawal').map((r) => r.startedAt.getTime()));
    const overdue = now.getTime() - last - WITHDRAWAL_MISSED_AFTER_MS;
    if (overdue >= 0) {
      // Still missing a day later is a new miss, so it is reported again.
      const latest = now.getTime() - (overdue % DAY_MS);
      missed.push({ job: 'withdrawal', at: new Date(latest), dueAt: new Date(latest - DAY_MS) }); // app-clock-ok: alert day and text only, never stored or ordered against a row
    }
  }
  return missed;
}

/** Cron lines a deploy was told not to write, and jobs whose switch is off. */
export function isJobEnabled(job: string, env: Record<string, string | undefined> = process.env): boolean {
  if (env[`DEPLOY_SCRAPER_${job.toUpperCase()}_JOB`] === '0') return false;
  return job !== 'closed' || FEATURE_FLAGS.ENABLE_CLOSED_IPO_JOB;
}

export async function loadMissedRuns(env: string, now: Date, since?: Date): Promise<MissedRun[]> {
  if (env !== 'prod' && env !== 'staging') return [];
  const [first] = await db
    .select({ at: sql<string | null>`min(${scraperSteps.createdAt})` })
    .from(scraperSteps)
    .where(like(scraperSteps.step, 'job:%'));
  if (!first?.at) return [];
  const rows = await db
    .select()
    .from(scraperSteps)
    .where(and(like(scraperSteps.step, 'job:%'), gte(scraperSteps.createdAt, new Date(now.getTime() - (LOOKBACK_DAYS + 1) * DAY_MS))));
  return findMissedRuns({
    now,
    env,
    since,
    runs: rows.map((r) => ({ job: r.step.slice('job:'.length), startedAt: r.createdAt, status: r.status, reason: r.reason, durationMs: r.durationMs, trigger: r.trigger })),
    // A raw min() comes back without a zone; the column holds UTC.
    recordStart: new Date(/[zZ]|[+-]\d\d(:?\d\d)?$/.test(first.at) ? first.at : `${first.at.replace(' ', 'T')}Z`),
    isEnabled: (job) => isJobEnabled(job),
    isHoliday: (dateIso) => defaultHolidayLookup.isHoliday(dateIso),
  });
}
