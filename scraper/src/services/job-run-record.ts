/**
 * Workflow 1 requirement 1.13: every job run records its start, end and result, so a missed or dead run can be told
 * from a quiet one. One `scraper_steps` row per run, `step = 'job:<name>'`:
 *   - inserted at START as status 'running' (created_at = start, on the DATABASE clock: it is ordered against other rows);
 *   - updated at END to ok | failed | skipped, with duration_ms (end = created_at + duration_ms).
 * A row still 'running' long after the wake ceiling means the process died. No row at all means it never started.
 * Recording is bounded and never throws: a job never fails because its record failed.
 */
import { randomUUID } from 'crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from '@ipodhan/shared';
import { scraperSteps } from '@ipodhan/shared/db/schema';
import { alertFailedRun } from './job-failure-alerts.js';
import { readWakeTrigger } from '../scheduler/wake-trigger.js';
import logger from '../utils/logger.js';
import { raceWithTimeout } from '../utils/race-with-timeout.js';

export const JOB_STEP_PREFIX = 'job:';
export const JOB_RUN_STATUSES = ['running', 'ok', 'failed', 'skipped'] as const;
export const jobStepName = (name: string): string => `${JOB_STEP_PREFIX}${name}`;

const RECORD_TIMEOUT_MS = 4000;
const MAX_REASON_CHARS = 500;
const SIGNAL_EXIT_CODE = 130;

export interface JobRun {
  name: string;
  /** Monotonic, for the duration only: the stored time comes from the database. */
  startedMs: number;
  cycleId: string;
  rowId: Promise<string | null>;
  skipped?: string;
  failure?: string;
  remark?: string;
  ended: boolean;
}

type EndStatus = 'ok' | 'failed' | 'skipped';

let current: JobRun | null = null;

function logRecordError(name: string, phase: string, error: unknown): void {
  const cause = (error as { cause?: { message?: string; code?: string } } | null)?.cause;
  logger.error(
    { job: name, phase, error: error instanceof Error ? error.message : String(error), cause: cause?.message, code: cause?.code },
    'Failed to write job run record (non-fatal)'
  );
}

const rowOf = (run: JobRun, status: string, reason: string | null, durationMs: number) => ({
  cycleId: run.cycleId,
  step: jobStepName(run.name),
  status,
  reason,
  durationMs,
  trigger: readWakeTrigger(),
});

function open(name: string): JobRun {
  const run: JobRun = { name, startedMs: performance.now(), cycleId: randomUUID(), rowId: Promise.resolve(null), ended: false };
  run.rowId = (async () => {
    const [row] = await db.insert(scraperSteps).values(rowOf(run, 'running', 'started', 0)).returning({ id: scraperSteps.id });
    return row?.id ?? null;
  })().catch((error: unknown) => {
    logRecordError(name, 'start', error);
    return null;
  });
  return run;
}

async function close(run: JobRun, status: EndStatus, reason: string | null): Promise<void> {
  if (run.ended) return;
  run.ended = true;
  const durationMs = Math.round(performance.now() - run.startedMs);
  const trimmed = reason === null ? null : reason.slice(0, MAX_REASON_CHARS);
  await raceWithTimeout(
    async () => {
      try {
        const id = await run.rowId;
        if (id) await db.update(scraperSteps).set({ status, reason: trimmed, durationMs }).where(eq(scraperSteps.id, id));
        // The start write failed: the database default would date the row at the END of the run.
        else await db.insert(scraperSteps).values({ ...rowOf(run, status, trimmed, durationMs), createdAt: sql`now() - ${durationMs} * interval '1 millisecond'` });
      } catch (error) {
        logRecordError(run.name, 'end', error);
      }
    },
    { timeoutMs: RECORD_TIMEOUT_MS, label: 'job run record' }
  );
  if (status === 'failed') await alertFailedRun(run.name, trimmed);
}

/** Start the record of this process's job. Does not wait for the database. */
export function startJobRun(name: string): void {
  current = open(name);
}

/** The job did not do its work (lock held, switched off, outside its window). */
export function noteJobSkipped(reason: string): void {
  if (current) current.skipped = reason;
}

export function noteJobFailure(reason: string): void {
  if (current) current.failure = reason;
}

/** Something the run completed with but a reader of the record should see. */
export function noteJobRemark(remark: string): void {
  if (current) current.remark = remark;
}

/** End the current record from the process's exit code. A second call does nothing. */
export async function endJobRun(exitCode: number): Promise<void> {
  const run = current;
  if (!run) return;
  if (exitCode === 0) return close(run, run.skipped ? 'skipped' : 'ok', run.skipped ?? run.remark ?? null);
  const fallback = exitCode === SIGNAL_EXIT_CODE ? 'stopped by a signal' : `exit code ${exitCode}`;
  // The remark is raised once, so a run that fails for another reason must still carry it.
  return close(run, 'failed', [run.failure || fallback, run.remark].filter(Boolean).join('; '));
}

/** A job that runs inside another one (the daily withdrawal read). `failureOf` returns why the result is a failure. */
export async function recordJobRun<T>(name: string, fn: () => Promise<T>, failureOf: (result: T) => string | null): Promise<T> {
  const run = open(name);
  try {
    const result = await fn();
    const failure = failureOf(result);
    await close(run, failure ? 'failed' : 'ok', failure);
    return result;
  } catch (error) {
    await close(run, 'failed', error instanceof Error ? error.message : String(error));
    throw error;
  }
}
