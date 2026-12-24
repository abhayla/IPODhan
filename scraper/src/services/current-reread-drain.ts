/**
 * OD-314: between data slots, read the final offer documents of current IPOs that an extractor bump
 * re-opened. A document cycle offers 3 reads and runs about 8 times a day, so 56 current IPOs took
 * days to show a release's document fixes.
 */
import logger from '../utils/logger.js';
import { istMinuteOfDay } from './admin-alerts.js';
import type { ExtractionOnlyCandidate, RereadCandidate, RereadSelection } from './document-cycle.js';
import type { AutoPersistDeps, AutoPersistResult, SpawnBudget } from './filing-auto-persist.js';

/**
 * No new IPO is started after this. Measured on prod 24 Dec 2026: a large filing takes 3 to 6
 * minutes, so one wake ends well inside the 30 minutes to the next one.
 */
export const CURRENT_REREAD_DRAIN_BUDGET_MS = 10 * 60 * 1000;
/** Cap on reads per wake; one RHP's price band ad may overdraw it by one. */
export const CURRENT_REREAD_DRAIN_MAX_SPAWNS = 6;

/**
 * IST minutes when the drain stays off, so `scraper:cycle` is free for the 09:45 opening-day check
 * and the 22:00 to 23:40 closed-IPO wakes, which skip when the lock is held.
 */
const QUIET_WINDOWS_IST: ReadonlyArray<readonly [number, number]> = [
  [9 * 60 + 15, 10 * 60],
  [21 * 60 + 30, 24 * 60],
];

export function isDrainQuietTime(now: Date): boolean {
  const minute = istMinuteOfDay(now);
  return QUIET_WINDOWS_IST.some(([from, to]) => minute >= from && minute < to);
}

export interface CurrentRereadDrainDeps {
  loadCandidates: () => Promise<RereadSelection>;
  visits: (current: RereadCandidate[]) => Array<{ ipo: ExtractionOnlyCandidate; finalsOnly: boolean }>;
  /** Null when another process holds the extraction lock. */
  acquireLock: () => Promise<(() => Promise<void>) | null>;
  buildPersistDeps: () => AutoPersistDeps;
  persist: (ipo: ExtractionOnlyCandidate, deps: AutoPersistDeps) => Promise<AutoPersistResult>;
  now?: () => number;
}

export interface CurrentRereadDrainSummary {
  outcome: 'read' | 'nothing_pending' | 'locked' | 'quiet_time';
  spawned: number;
  ipos: number;
  durationMs: number;
}

export async function drainCurrentRereads(deps: CurrentRereadDrainDeps): Promise<CurrentRereadDrainSummary> {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const summary: CurrentRereadDrainSummary = { outcome: 'nothing_pending', spawned: 0, ipos: 0, durationMs: 0 };
  if (isDrainQuietTime(new Date(startedAt))) return { ...summary, outcome: 'quiet_time' };

  const selection = await deps.loadCandidates();
  const current = selection.candidates.filter((c) => c.upcomingOrOpen || c.justClosed);
  const imminent = new Set(current.filter((c) => c.purgeImminent).map((c) => c.id));
  // Final documents only; a current IPO's drafts stay with the cycle.
  const visits = deps.visits(current).filter((v) => v.finalsOnly || imminent.has(v.ipo.id));
  if (visits.length === 0) return summary;

  const release = await deps.acquireLock();
  if (!release) return { ...summary, outcome: 'locked' };
  try {
    const budget: SpawnBudget = { remaining: CURRENT_REREAD_DRAIN_MAX_SPAWNS, phase: 'rereads', pairOverdraw: 1 };
    const persistDeps = deps.buildPersistDeps();
    persistDeps.spawnBudget = budget;
    persistDeps.attemptedDocumentIds = new Set<string>();
    persistDeps.skipAnchorPass = true;
    persistDeps.deadlineMs = startedAt + CURRENT_REREAD_DRAIN_BUDGET_MS;
    persistDeps.now = now;
    for (const { ipo, finalsOnly } of visits) {
      if (now() - startedAt >= CURRENT_REREAD_DRAIN_BUDGET_MS || budget.remaining <= 0) break;
      budget.finalsOnly = finalsOnly;
      const before = now();
      try {
        const result = await deps.persist(ipo, persistDeps);
        if (result.spawned > 0) {
          summary.ipos++;
          summary.spawned += result.spawned;
          summary.outcome = 'read';
          // The measured time per document, read from the wake log.
          logger.info(
            { ipoId: ipo.id, slug: ipo.slug, spawned: result.spawned, persisted: result.persisted, failed: result.failed, elapsedMs: now() - before },
            'Current re-read drain (OD-314): final documents read'
          );
        }
        if (result.boxBusy) break;
      } catch (error) {
        logger.error(
          { ipoId: ipo.id, cause: error instanceof Error ? error.message : String(error) },
          'Current re-read drain (OD-314): one IPO failed (non-fatal)'
        );
      }
    }
  } finally {
    await release();
  }
  summary.durationMs = now() - startedAt;
  return summary;
}
