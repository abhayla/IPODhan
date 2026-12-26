/**
 * OD-320: between data slots, read the final offer documents of current IPOs that an extractor bump
 * re-opened. A document cycle offers 3 reads and runs about 8 times a day, so 56 current IPOs took
 * days to show a release's document fixes. It also reads an NSE ratios advert never read, which the
 * cycle would leave until its next slot.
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
 * IST minutes when the drain stays off: the wake before each data slot (a long read would make the
 * slot wake skip), the 09:45 opening-day check and the 22:00 to 23:40 closed-IPO wakes. The
 * 00:00 slot falls in the night window.
 */
const QUIET_WINDOWS_IST: ReadonlyArray<readonly [number, number]> = [
  [7 * 60 + 30, 8 * 60],
  [9 * 60 + 15, 10 * 60],
  [13 * 60 + 30, 14 * 60],
  [21 * 60 + 30, 24 * 60],
];

export function isDrainQuietTime(now: Date): boolean {
  const minute = istMinuteOfDay(now);
  return QUIET_WINDOWS_IST.some(([from, to]) => minute >= from && minute < to);
}

/** Long enough to outlive a release's re-reads; the key carries the extractor version. */
const READ_LEDGER_TTL_SECONDS = 7 * 24 * 60 * 60;

/** Document ids the drain has already read at this extractor version, kept across wakes. */
export interface ReadLedger {
  load: () => Promise<string[]>;
  add: (documentIds: string[]) => Promise<void>;
}

export function redisReadLedger(
  redis: { smembers: (key: string) => Promise<string[]>; sadd: (key: string, ...ids: string[]) => Promise<number>; expire: (key: string, seconds: number) => Promise<number> },
  extractorVersion: string
): ReadLedger {
  const key = `reread-drain:read:${extractorVersion}`;
  return {
    load: () => redis.smembers(key),
    add: async (documentIds) => {
      await redis.sadd(key, ...documentIds);
      await redis.expire(key, READ_LEDGER_TTL_SECONDS);
    },
  };
}

/** The writer skips every id in this set; the earlier-read ones it actually met are kept for the log. */
class AttemptedIds extends Set<string> {
  readonly refused = new Set<string>();
  private readonly earlier: ReadonlySet<string>;
  constructor(earlier: string[]) {
    super();
    this.earlier = new Set(earlier);
    for (const id of earlier) super.add(id);
  }
  override has(id: string): boolean {
    if (this.earlier?.has(id)) this.refused.add(id);
    return super.has(id);
  }
}

export interface CurrentRereadDrainDeps {
  loadCandidates: () => Promise<RereadSelection>;
  /** Current IPOs with an NSE ratios advert never read. A failure here never stops the re-reads. */
  loadAdverts?: () => Promise<RereadCandidate[]>;
  visits: (current: RereadCandidate[]) => Array<{ ipo: ExtractionOnlyCandidate; finalsOnly: boolean }>;
  /** Null when another process holds the extraction lock. */
  acquireLock: () => Promise<(() => Promise<void>) | null>;
  buildPersistDeps: () => AutoPersistDeps;
  persist: (ipo: ExtractionOnlyCandidate, deps: AutoPersistDeps) => Promise<AutoPersistResult>;
  readLedger: ReadLedger;
  now?: () => number;
}

export interface CurrentRereadDrainSummary {
  outcome: 'read' | 'nothing_pending' | 'locked' | 'quiet_time';
  spawned: number;
  ipos: number;
  durationMs: number;
  /** Why the advert query failed on this wake; the re-reads still ran. */
  advertError?: string;
}

function causeOf(error: unknown): string {
  const e = error as Error & { cause?: { message?: string; code?: string } };
  const cause = e?.cause;
  return cause ? `${e.message} (${cause.code}: ${cause.message})` : String(e?.message ?? e);
}

/** A new advert waits for every re-read of an IPO open for bidding, and for nothing else. */
function withAdverts(
  rereads: Array<{ ipo: RereadCandidate | ExtractionOnlyCandidate; finalsOnly: boolean }>,
  current: RereadCandidate[],
  adverts: RereadCandidate[]
): Array<{ ipo: ExtractionOnlyCandidate; finalsOnly: boolean; advertOnly?: boolean }> {
  const bidding = new Set(current.filter((c) => c.upcomingOrOpen && !c.upcoming).map((c) => c.id));
  const after = rereads.reduce((last, v, i) => (bidding.has(v.ipo.id) ? i + 1 : last), 0);
  // Open for bidding, then opening soonest, then awaiting listing.
  const rank = (c: RereadCandidate): number => (c.upcoming ? 1 : c.upcomingOrOpen ? 0 : 2);
  const opens = (c: RereadCandidate): number => c.openDate?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const advertVisits = [...adverts]
    .sort((a, b) => rank(a) - rank(b) || opens(a) - opens(b))
    .map((ipo) => ({ ipo, finalsOnly: true, advertOnly: true }));
  return [...rereads.slice(0, after), ...advertVisits, ...rereads.slice(after)];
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
  const rereads = deps.visits(current).filter((v) => v.finalsOnly || imminent.has(v.ipo.id));
  let adverts: RereadCandidate[] = [];
  try {
    adverts = (await deps.loadAdverts?.()) ?? [];
  } catch (error) {
    summary.advertError = causeOf(error);
    logger.error({ cause: summary.advertError }, 'Current re-read drain (OD-320): unread advert query failed, re-reads continue');
  }
  const visits = withAdverts(rereads, current, adverts);
  if (visits.length === 0) return summary;

  const release = await deps.acquireLock();
  if (!release) return { ...summary, outcome: 'locked' };
  try {
    const budget: SpawnBudget = { remaining: CURRENT_REREAD_DRAIN_MAX_SPAWNS, phase: 'rereads', pairOverdraw: 1 };
    const persistDeps = deps.buildPersistDeps();
    // An unreadable ledger throws: without it a document whose stamp fails is read on every wake.
    const attempted = new AttemptedIds(await deps.readLedger.load());
    const recorded = new Set<string>(attempted);
    persistDeps.spawnBudget = budget;
    persistDeps.attemptedDocumentIds = attempted;
    persistDeps.skipAnchorPass = true;
    persistDeps.deadlineMs = startedAt + CURRENT_REREAD_DRAIN_BUDGET_MS;
    persistDeps.now = now;
    // Drafts stay with the cycle, also for an IPO whose files are about to be purged.
    budget.finalsOnly = true;
    for (const { ipo, advertOnly } of visits) {
      if (now() - startedAt >= CURRENT_REREAD_DRAIN_BUDGET_MS || budget.remaining <= 0) break;
      const before = now();
      budget.phase = advertOnly ? 'ratios-advert' : 'rereads';
      try {
        const result = await deps.persist(ipo, persistDeps);
        if (result.spawned > 0) {
          summary.ipos++;
          summary.spawned += result.spawned;
          summary.outcome = 'read';
          // The measured time per document, read from the wake log.
          logger.info(
            { ipoId: ipo.id, slug: ipo.slug, spawned: result.spawned, persisted: result.persisted, failed: result.failed, elapsedMs: now() - before },
            'Current re-read drain (OD-320): final documents read'
          );
        }
        // A busy box means the last id was never read, so nothing of this call is recorded.
        if (result.boxBusy) break;
        const fresh = [...attempted].filter((id) => !recorded.has(id));
        if (fresh.length > 0) {
          await deps.readLedger.add(fresh);
          for (const id of fresh) recorded.add(id);
        }
      } catch (error) {
        logger.error(
          { ipoId: ipo.id, cause: error instanceof Error ? error.message : String(error) },
          'Current re-read drain (OD-320): one IPO failed (non-fatal)'
        );
      }
    }
    if (attempted.refused.size > 0) {
      logger.warn(
        { refused: attempted.refused.size, documentIds: [...attempted.refused].slice(0, 10) },
        'Current re-read drain (OD-320): still pending after a read at this version, left to the document cycle'
      );
    }
  } finally {
    await release();
  }
  summary.durationMs = now() - startedAt;
  return summary;
}
