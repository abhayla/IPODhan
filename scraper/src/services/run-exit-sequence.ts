import { raceWithTimeout } from '../utils/race-with-timeout.js';
import { flushOwnerNotify } from './owner-notify.js';
import { finishShadowRun } from './shadow-run-finish.js';

/** Exit sequence shared by the one-shot jobs: alerts out, bounded wait for shadow compares, then their alert out. Never throws. */
export async function finishRun(): Promise<void> {
  await flushOwnerNotify();
  await finishShadowRun();
  await flushOwnerNotify();
}

/** Same sequence for a SIGTERM/SIGINT exit, after the lock release, bounded so a hung send cannot hold the exit past PM2's SIGKILL. */
export async function finishRunOnSignal(timeoutMs = 4000): Promise<void> {
  await raceWithTimeout(finishRun, { timeoutMs, label: 'shadow run finish on signal' });
}
