import { makeLoggerSync } from '@ipodhan/shared/logger-flush';
import { flushShadowCounters } from '@ipodhan/shared/write-path';
import { raceWithTimeout } from '../utils/race-with-timeout.js';
import { flushOwnerNotify } from './owner-notify.js';
import { finishShadowRun } from './shadow-run-finish.js';

/** Exit sequence shared by the one-shot jobs: alerts out, bounded wait for shadow compares, then their alert out. Never throws. */
export async function finishRun(): Promise<void> {
  await flushOwnerNotify();
  await finishShadowRun();
  await flushOwnerNotify();
}

/** Same sequence for a SIGTERM/SIGINT exit, after the lock release, bounded so a hung send cannot hold the exit past the wrapper's kill-after. */
export async function finishRunOnSignal(timeoutMs = 4000): Promise<void> {
  await raceWithTimeout(finishRun, { timeoutMs, label: 'shadow run finish on signal' });
}

type SignalTarget = Pick<NodeJS.Process, 'on' | 'removeListener' | 'listenerCount' | 'kill' | 'pid'>;

/**
 * Fallback for a signal that reaches a process with no handler of its own (it would die without an 'exit' event).
 * It is registered first, so it runs BEFORE a job's own handler: when any other listener exists that handler owns the
 * exit (lock release, then finishRunOnSignal) and this one must not flush, or it would clear the counters first.
 */
export function installFallbackSignalFlush(target: SignalTarget = process): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    const flushOnSignal = (): void => {
      if (target.listenerCount(signal) > 1) return;
      makeLoggerSync();
      flushShadowCounters();
      target.removeListener(signal, flushOnSignal);
      if (target.listenerCount(signal) === 0) target.kill(target.pid, signal);
    };
    target.on(signal, flushOnSignal);
  }
}
