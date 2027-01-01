/**
 * Workflow 1 requirement 1.14 (D215): a failed job alerts the owner the same day, once per job per IST
 * day, when open or upcoming IPOs are affected. Every other job failure is a line in the 09:00 digest.
 *
 * Two callers: the job-run record when a run ends failed (at once), and the data wake before the digest
 * (`sweepFailedJobs`, which also catches a dead process and retries an alert the Notifier refused).
 * A job that never started (requirement 1.15, job-absence-monitor.ts) takes the same route.
 * Notifier only (OD-112). Nothing here ever throws into a job.
 */
import { and, gte, inArray, like, sql } from 'drizzle-orm';
import { db, getRedisClient } from '@ipodhan/shared';
import { scraperSteps } from '@ipodhan/shared/db/schema';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { logger } from '../utils/logger.js';
import { raceWithTimeout } from '../utils/race-with-timeout.js';
import { loadMissedRuns, type MissedRun } from './job-absence-monitor.js';
import { redisClaims } from './live-slot-miss-monitor.js';
import { sendOwnerAlert } from './owner-notify.js';

const JOB_PREFIX = 'job:';
const HOUR_MS = 3_600_000;
/** A run still 'running' after this has died (the wake ceiling, job-run-record.ts). */
const DEAD_RUN_AFTER_MS = 2 * HOUR_MS;
const SWEEP_LOOKBACK_MS = 24 * HOUR_MS;
const ALERT_TIMEOUT_MS = 4000;
const MAX_REASON_CHARS = 200;
/** Times of missed runs printed on one digest line; the rest are counted. */
const MAX_MISSED_TIMES = 6;

const JOB_NAMES: Record<string, string> = {
  data: 'Data job',
  live: 'Live figures job',
  opening: 'Opening-day check',
  closed: 'Closed IPO job',
  price: 'Price after listing job',
  listing: 'Listing day price job',
  withdrawal: 'Withdrawn IPO check',
};

/** The jobs whose work is open or upcoming IPOs. The others work only on closed or listed ones. */
const CURRENT_IPO_JOBS: ReadonlySet<string> = new Set(['data', 'live', 'opening']);

export interface JobFailure {
  job: string;
  /** When the run failed. */
  at: Date;
  reason: string | null;
  /** Set for a job that never started (requirement 1.15): the slot that got no run. */
  missedSlot?: Date;
}

export const missedToFailure = (m: MissedRun): JobFailure => ({ job: m.job, at: m.at, reason: null, missedSlot: m.dueAt });

export interface JobFailureDeps {
  env: string;
  now?: Date;
  isClaimed(key: string): Promise<boolean>;
  claim(key: string): Promise<void>;
  send: typeof sendOwnerAlert;
  hasCurrentIpos(): Promise<boolean>;
  /**
   * `everyMiss`: every slot missed since `missedSince` (the digest), not only each job's latest (the instant
   * alert). `onMissedUnread` is told when that check could not run, so an unread result never reads as "none".
   */
  loadFailures(
    since: Date,
    opts?: { everyMiss: boolean; until?: Date; missedSince?: Date; onMissedUnread?(reason: string): void }
  ): Promise<JobFailure[]>;
  /** Start of a window the digest could not read, per kind; kept with no expiry. */
  heldWindow?: { get(kind: WindowKind): Promise<Date | null>; set(kind: WindowKind, from: Date): Promise<void> };
}

type WindowKind = 'failed' | 'missed';
const heldWindowKey = (env: string, kind: WindowKind): string => `job-digest-from:${env}:${kind}`;

export interface JobFailureDigest {
  lines: string[];
  /** Some of the window could not be read; `lines` says so. */
  incomplete: boolean;
  /** Called only after the Notifier accepted the digest: moves each window, or keeps the unread one. */
  accepted(): Promise<void>;
}

export type JobFailureOutcome = 'sent' | 'already-sent' | 'digest' | 'unsent';

export const jobFailureKey = (env: string, job: string, at: Date): string => `job-fail:${env}:${job}:${istDayIso(at)}`;

/** Marks the one missed slot an instant alert named, so the digest names the day's other misses and not this one. */
const missedSlotKey = (env: string, job: string, slot: Date): string => `job-missed-slot:${env}:${job}:${slot.toISOString()}`;

const jobName = (job: string): string => JOB_NAMES[job] ?? `${job} job`;

const istTime = (at: Date): string =>
  `${at.toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} IST`;

function plainReason(reason: string | null): string {
  if (!reason) return 'no reason recorded';
  const exit = /^exit code (\d+)$/.exec(reason);
  const text = exit ? `the job ended with an error (exit code ${exit[1]})` : reason.replace(/\s+/g, ' ');
  return text.length > MAX_REASON_CHARS ? `${text.slice(0, MAX_REASON_CHARS)}...` : text;
}

const errorText = (error: unknown): string => {
  const cause = (error as { cause?: { message?: string } } | null)?.cause?.message;
  const message = error instanceof Error ? error.message : String(error);
  return cause ? `${message} (${cause})` : message;
};

export function failureFromRow(
  row: { step: string; status: string; reason: string | null; durationMs: number; createdAt: Date },
  now: Date
): JobFailure | null {
  const job = row.step.slice(JOB_PREFIX.length);
  if (row.status === 'failed') return { job, at: new Date(row.createdAt.getTime() + row.durationMs), reason: row.reason };
  const deadAt = new Date(row.createdAt.getTime() + DEAD_RUN_AFTER_MS);
  if (row.status !== 'running' || deadAt > now) return null;
  return { job, at: deadAt, reason: 'the job did not finish (its process stopped)' };
}

async function defaultDeps(): Promise<JobFailureDeps> {
  const env = process.env.DEPLOY_SLOT ?? 'unknown-env';
  return {
    env,
    heldWindow: {
      get: async (kind) => {
        const value = await getRedisClient().get(heldWindowKey(env, kind));
        return value ? new Date(value) : null;
      },
      set: async (kind, from) => void (await getRedisClient().set(heldWindowKey(env, kind), from.toISOString())),
    },
    send: sendOwnerAlert,
    ...redisClaims(getRedisClient() as never),
    hasCurrentIpos: async () => {
      const result = (await db.execute(
        sql`SELECT count(*)::int AS n FROM ipos WHERE hidden_at IS NULL AND status::text IN ('UPCOMING', 'OPEN')`
      )) as unknown as { rows: Array<{ n: number }> };
      return Number(result.rows[0]?.n ?? 0) > 0;
    },
    loadFailures: async (since, opts) => {
      const now = opts?.until ?? new Date();
      const rows = await db
        .select()
        .from(scraperSteps)
        .where(
          and(
            like(scraperSteps.step, `${JOB_PREFIX}%`),
            inArray(scraperSteps.status, ['failed', 'running']),
            // A run starts up to the dead-run ceiling before it fails.
            gte(scraperSteps.createdAt, new Date(since.getTime() - DEAD_RUN_AFTER_MS))
          )
        );
      // A check that cannot run must not hide the failures already read.
      const missed = await loadMissedRuns(
        process.env.DEPLOY_SLOT ?? '',
        now,
        opts?.everyMiss ? (opts.missedSince ?? since) : undefined
      ).catch((error: unknown) => {
        logger.warn({ reason: errorText(error) }, 'Jobs that never started not checked (non-fatal)');
        opts?.onMissedUnread?.(errorText(error));
        return [];
      });
      const failed = rows.map((r) => failureFromRow(r, now)).filter((f): f is JobFailure => f !== null && f.at >= since);
      // With `everyMiss` the monitor has already applied `since`; filtering its result again would drop a slot
      // that ended just before the last digest and could only be judged just after it.
      const notStarted = missed.map(missedToFailure).filter((f) => opts?.everyMiss || f.at >= since);
      return [...failed, ...notStarted]
        .sort((a, b) => a.at.getTime() - b.at.getTime());
    },
  };
}

export async function alertJobFailure(failure: JobFailure, deps: JobFailureDeps): Promise<JobFailureOutcome> {
  if (!CURRENT_IPO_JOBS.has(failure.job)) return 'digest';
  const key = jobFailureKey(deps.env, failure.job, failure.at);
  try {
    if (await deps.isClaimed(key)) return 'already-sent';
  } catch (error) {
    // Redis down must not silence the alert; the Notifier dedupeKey guards a repeat.
    logger.warn({ key, reason: errorText(error) }, 'Job failure alert: claim not read - alerting');
  }
  let affected = true;
  try {
    affected = await deps.hasCurrentIpos();
  } catch (error) {
    logger.warn({ job: failure.job, reason: errorText(error) }, 'Job failure alert: IPO count not read - alerting');
  }
  if (!affected) return 'digest';
  const name = jobName(failure.job);
  const what = failure.missedSlot
    ? `${name} was due on ${istTime(failure.missedSlot)} and had not run by ${istTime(failure.at)}.`
    : `${name} failed on ${istTime(failure.at)}: ${plainReason(failure.reason)}`;
  const out = await deps.send('P1', `[${deps.env}] ${name} ${failure.missedSlot ? 'did not start' : 'failed'}`, {
    body: `${what}\nOpen or upcoming IPOs may be showing old data. No further alert for this job today.`,
    type: 'job-failed',
    dedupeKey: key,
  });
  if (!out.sent) {
    logger.warn({ key, reason: out.reason }, 'Job failure alert NOT sent - retried on the next data wake');
    return 'unsent';
  }
  try {
    await deps.claim(key);
    if (failure.missedSlot) await deps.claim(missedSlotKey(deps.env, failure.job, failure.missedSlot));
  } catch (error) {
    logger.warn({ key, reason: errorText(error) }, 'Job failure alert sent, but its claim write failed');
  }
  logger.info({ key }, 'Job failure alert sent');
  return 'sent';
}

/** The job-run record's hook: a run has just ended failed. Bounded, never throws. */
export async function alertFailedRun(job: string, reason: string | null): Promise<void> {
  await raceWithTimeout(
    async () => {
      try {
        await alertJobFailure({ job, at: new Date(), reason }, await defaultDeps()); // app-clock-ok: the alert's IST day and text only
      } catch (error) {
        logger.warn({ job, reason: errorText(error) }, 'Job failure alert failed (non-fatal)');
      }
    },
    { timeoutMs: ALERT_TIMEOUT_MS, label: 'job failure alert' }
  );
}

/** Every failure of the last day that has not been alerted yet. Never throws. */
export async function sweepFailedJobs(deps?: JobFailureDeps): Promise<void> {
  try {
    const d = deps ?? (await defaultDeps());
    const now = d.now ?? new Date();
    for (const failure of await d.loadFailures(new Date(now.getTime() - SWEEP_LOOKBACK_MS))) {
      await alertJobFailure(failure, d);
    }
  } catch (error) {
    logger.warn({ reason: errorText(error) }, 'Job failure sweep failed (non-fatal)');
  }
}

function missedLine(name: string, missed: JobFailure[]): string {
  const due = missed.map((m) => m.missedSlot!).sort((a, b) => a.getTime() - b.getTime());
  if (due.length === 1) return `- ${name} did not start: due on ${istTime(due[0])}, no run by ${istTime(missed[0].at)}`;
  const listed = due.slice(0, MAX_MISSED_TIMES).map(istTime).join('; ');
  const more = due.length - MAX_MISSED_TIMES;
  const rest = more > 0 ? ` and ${more} more, last due on ${istTime(due[due.length - 1])}` : '';
  return `- ${name} did not start ${due.length} times, due on: ${listed}${rest}`;
}

const NEXT_AGAIN = 'The next digest checks this period again.';

/** One digest line per job for the failures since the last digest that raised no alert. Never throws. */
export async function jobFailureDigest(since: Date, deps?: JobFailureDeps, until?: Date): Promise<JobFailureDigest> {
  // `until` is the instant the digest saves as sent: a slot judgeable after it belongs to the next digest only.
  const readAt = until ?? new Date(); // app-clock-ok: the digest's window end
  const from: Record<WindowKind, Date> = { failed: since, missed: since };
  let windowsKnown = true;
  let failedRead = true;
  let missedRead = true;
  const unread: string[] = [];
  let lines: string[] = [];
  let d: JobFailureDeps | undefined;
  try {
    d = deps ?? (await defaultDeps());
    try {
      for (const kind of ['failed', 'missed'] as const) {
        const held = await d.heldWindow?.get(kind);
        if (held && held < since) from[kind] = held;
      }
    } catch (error) {
      // The stored windows stay as they are: an earlier unread period is still in them.
      windowsKnown = false;
      logger.warn({ reason: errorText(error) }, 'Job digest window not read (non-fatal)');
      unread.push(`- An earlier unchecked period could not be read: ${plainReason(errorText(error))}. ${NEXT_AGAIN}`);
    }
    const failures = await d.loadFailures(from.failed, {
      everyMiss: true,
      until,
      missedSince: from.missed,
      onMissedUnread: (reason) => {
        missedRead = false;
        unread.push(`- Missed runs could not be checked: ${plainReason(reason)}. ${NEXT_AGAIN}`);
      },
    });
    lines = await failureLines(failures, d);
  } catch (error) {
    failedRead = missedRead = false;
    logger.warn({ reason: errorText(error) }, 'Job failures for the digest not read (non-fatal)');
    unread.push(`- Job failures could not be read: ${plainReason(errorText(error))}. ${NEXT_AGAIN}`);
  }
  return {
    // First, so the digest's length limit never cuts them.
    lines: [...unread, ...lines],
    incomplete: unread.length > 0,
    accepted: async () => {
      if (!windowsKnown || !d?.heldWindow) return;
      await d.heldWindow.set('failed', failedRead ? readAt : from.failed);
      await d.heldWindow.set('missed', missedRead ? readAt : from.missed);
    },
  };
}

async function failureLines(failures: JobFailure[], d: JobFailureDeps): Promise<string[]> {
  const byJob = new Map<string, JobFailure[]>();
  for (const failure of failures) {
    const alerted = failure.missedSlot
      ? missedSlotKey(d.env, failure.job, failure.missedSlot)
      : jobFailureKey(d.env, failure.job, failure.at);
    if (await d.isClaimed(alerted)) continue;
    const group = `${failure.job}:${failure.missedSlot ? 'missed' : 'failed'}`;
    byJob.set(group, [...(byJob.get(group) ?? []), failure]);
  }
  return [...byJob.values()].map((group) => {
    const last = group.reduce((a, b) => (b.at > a.at ? b : a));
    if (last.missedSlot) return missedLine(jobName(last.job), group);
    const times = group.length === 1 ? 'once' : `${group.length} times`;
    return `- ${jobName(last.job)} failed ${times}, last on ${istTime(last.at)}: ${plainReason(last.reason)}`;
  });
}

export const jobFailureDigestLines = async (since: Date, deps?: JobFailureDeps, until?: Date): Promise<string[]> =>
  (await jobFailureDigest(since, deps, until)).lines;
