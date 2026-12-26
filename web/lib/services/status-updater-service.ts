/**
 * IPO Status Updater Service
 *
 * Automatically updates IPO statuses based on open_date / close_date /
 * listing_date. The transition rules live in a single pure function,
 * computeTargetStatus, so the full state machine is unit-testable and there is
 * one source of truth.
 *
 * @module web/lib/services/status-updater-service
 */

import { isHiddenIpo, scraperWriteBlockColumns, scraperWriteBlocked } from '@ipodhan/shared/services/scraper-write-block';
import { getDb } from '@/lib/db';
import { ipos, fieldSources } from '@/lib/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { filterPatchUnderHold } from '@ipodhan/shared/services/field-hold';
import { getRedisClient } from '@/lib/cache/redis-client';
import { getIPOBySlugKey, getIPOByIdKey } from '@/lib/cache/cache-keys';
import { DataConflictsRepository } from '@ipodhan/shared/repositories/data-conflicts-repository';
import {
  LADDER_RANK,
  LADDER_EVIDENCE_FIELDS,
  isBackwardMove,
  decideBackwardMove,
  hasListingEvidence,
  type StatusEvidence,
  type BackwardDecision,
} from '@ipodhan/shared/utils/ipo-status-ladder';
import { isBehaviourConflict } from '@ipodhan/shared/utils/conflict-reasons';
import { revalidateForSlugs } from './page-revalidation-service';
import { clearListCachesAfterStatusChange } from './status-change-list-caches';
import { istDateIso } from '@/lib/utils/ist-date';

export type IPOStatus = 'UPCOMING' | 'OPEN' | 'CLOSED' | 'LISTED' | 'WITHDRAWN' | 'POSTPONED' | 'DELISTED';

/**
 * I4 / W-41 — TERMINAL statuses. These are set by an exchange signal (a BSE
 * public notice, an NSE status text), never by the calendar, and the calendar
 * must never take them back: a withdrawn IPO's close_date still passes and its
 * (never-happening) listing date may still exist, so an unguarded
 * computeTargetStatus would silently walk it WITHDRAWN -> CLOSED -> LISTED and
 * republish a dead issue as a listed company. Only a source that can observe
 * the issue coming back (or a manual admin edit) may clear these.
 */
// #983 / OD-132: DELISTED is set by the post-listing price job after three explicit exchange
// delisted reports; its listing date has passed, so the ladder would otherwise write LISTED back.
export const TERMINAL_STATUSES = ['WITHDRAWN', 'POSTPONED', 'DELISTED'] as const;

/** Pure guard: is this stored status one the date ladder must not overwrite? */
export function isTerminalStatus(status: string | null | undefined): boolean {
  return (TERMINAL_STATUSES as readonly string[]).includes(String(status ?? '').toUpperCase());
}

/**
 * T-328 (LIFECYCLE-1, belt-and-suspenders half of HOLD): the date field that
 * DRIVES each transition computeTargetStatus can produce. If that field has
 * an unresolved HIGH_VALUE data_conflicts row for this IPO, the transition is
 * skipped this cycle rather than acted on — the scraper-side HOLD in
 * data-consolidation-service.ts already stops the wrong value from being
 * written, but this is an independent second check in case a disputed value
 * reached `ipos` some other way (an older code path, a manual repair with a
 * lingering unresolved conflict row, etc.). `listingDate` is not a
 * HIGH_VALUE field (see cross-source-disagreement-monitor.ts
 * HIGH_VALUE_FIELDS), so CLOSED→LISTED is never held by this check.
 */
const TRANSITION_DRIVING_FIELD: Partial<Record<`${IPOStatus}->${IPOStatus}`, string>> = {
  'UPCOMING->OPEN': 'openDate',
  'OPEN->CLOSED': 'closeDate',
};

/** Pure lookup — which field (if any) drives a given status transition. */
export function getTransitionDrivingField(from: IPOStatus, to: IPOStatus): string | undefined {
  return TRANSITION_DRIVING_FIELD[`${from}->${to}`];
}

/**
 * Pure decision: given the driving field for a transition and the IPO's
 * unresolved data_conflicts rows, should the transition be held? True only
 * when the driving field itself has an unresolved conflict — an unresolved
 * conflict on an unrelated field must not block an otherwise-safe transition.
 */
export function isTransitionHeld(
  drivingField: string | undefined,
  unresolvedConflicts: { fieldName: string; resolutionReason?: string | null; documentId?: string | null }[]
): boolean {
  if (!drivingField) return false;
  // OD-75 review round 2 (PR #914): an admin-only row (a source moving its OWN value) is a record,
  // not a dispute — holding on it would freeze OPEN->CLOSED for as long as the row stays open.
  // OD-90: a corrigendum suggestion waits for an admin; it is not a dispute either.
  return unresolvedConflicts.some((c) => c.fieldName === drivingField && isBehaviourConflict(c));
}

// #1256: the forward-only rule (spec row 8, OD-83) lives in ONE place shared with the scraper's
// consolidation status write: @ipodhan/shared/utils/ipo-status-ladder.
export { LADDER_RANK, isBackwardMove, decideBackwardMove };
export type { StatusEvidence, BackwardDecision };

export type StatusEvidenceLoader = (ipoId: string) => Promise<StatusEvidence[]>;
export type ListingEvidenceLoader = (
  ipoId: string, listingDate: string | null, today: string, closeDate: string | null,
  extra?: { openDate: string | null; status: string | null }
) => Promise<boolean>;

/** OD-190: the listing price and the listing date's provenance for one IPO, read only when LISTED is on the table. */
function dbListingEvidenceLoader(db: Awaited<ReturnType<typeof getDb>>): ListingEvidenceLoader {
  return async (ipoId, listingDate, today, closeDate, extra) => {
    const res = await db.execute(sql`
      SELECT i.listing_price_historical::text AS "historical", lp.listing_price::text AS "performance",
             fs.source::text AS "source", fs.witnesses AS "witnesses"
        FROM ipos i
        LEFT JOIN listing_performance lp ON lp.ipo_id = i.id
        LEFT JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'listingDate' AND fs.row_key = ''
       WHERE i.id = ${ipoId}`);
    const row = ((res as { rows?: Array<Record<string, any>> }).rows ?? (res as unknown as Array<Record<string, any>>))[0];
    if (!row) return false;
    return hasListingEvidence({
      today, closeDate, openDate: extra?.openDate ?? null, status: extra?.status ?? null, listingDate, listingDateSource: row.source ?? null, listingDateWitnesses: row.witnesses ?? null,
      listingPrice: Number(row.performance) > 0 ? row.performance : row.historical ?? null,
    });
  };
}

function dbEvidenceLoader(db: Awaited<ReturnType<typeof getDb>>): StatusEvidenceLoader {
  return async (ipoId) => {
    const rows = await db
      .select({
        fieldName: fieldSources.fieldName,
        source: fieldSources.source,
        previousValue: fieldSources.previousValue,
        previousSource: fieldSources.previousSource,
        updatedAt: fieldSources.updatedAt,
      })
      .from(fieldSources)
      .where(
        and(
          eq(fieldSources.ipoId, ipoId),
          eq(fieldSources.tableName, 'ipos'),
          eq(fieldSources.rowKey, ''),
          inArray(fieldSources.fieldName, [...LADDER_EVIDENCE_FIELDS])
        )
      );
    return rows.map((r) => ({
      ...r,
      source: String(r.source),
      previousSource: r.previousSource === null ? null : String(r.previousSource),
    }));
  };
}

/**
 * E-status-updater-prov (OD-88, OD-73): the lineage a status flip records on the (ipos, '', status)
 * field_sources row. The row's source stays what the last scraper write set (every rank rule keeps
 * working); the last flip by the updater is recorded here as history (`lastFlip`), so a later scraper write that merges its own lineage never leaves a stale 'derived' claim.
 */
export function statusFlipLineage(from: string, to: string): Record<string, unknown> {
  return { lastFlip: { by: 'status-updater', from, to } };
}

/** A status an admin holds, or a locked IPO, that the dates no longer support. It is kept; the owner is told. */
export interface HeldStatusContradiction {
  id: string;
  slug: string;
  companyName: string;
  held: string;
  byDates: string;
  /** True when the whole IPO is locked, not only its status. */
  wholeIpo?: boolean;
}

/** IPOs whose status an admin holds (released in the admin editor). */
export type HeldStatusLoader = () => Promise<Set<string>>;

function dbHeldStatusLoader(db: Awaited<ReturnType<typeof getDb>>): HeldStatusLoader {
  return async () => {
    const res = await db.execute(sql`
      SELECT ipo_id::text AS "ipoId" FROM field_protection_metadata
       WHERE table_name = 'ipos' AND field_name = 'status' AND is_protected = true`);
    const rows = (res as unknown as { rows?: Array<{ ipoId: string }> }).rows ?? (res as unknown as Array<{ ipoId: string }>);
    return new Set(rows.map((r) => r.ipoId));
  };
}

/** Rows the refresh UPDATE changed. A flip over an ADMIN row, or an old row with no status row, changes 0. */
export type StatusFlipWriter = (
  db: Awaited<ReturnType<typeof getDb>>,
  row: { id: string; status: string },
  target: string
) => Promise<{ provenanceRowsRefreshed: number; held?: boolean }>;

/**
 * One transaction per flip: the ipos write as before, then the status provenance row's time and previous
 * value. updated_at is the DATABASE clock (the one every other writer of this column uses, F-210). The
 * ADMIN guard is in the WHERE, so a row an admin took over is never overwritten (OD-131). source and
 * confidence are NOT touched.
 */
export const dbStatusFlipWriter: StatusFlipWriter = async (db, row, target) => {
  return db.transaction(async (tx) => {
    // Read again under the row lock, so a hold saved since the pass began is never overwritten.
    const { dropped } = await filterPatchUnderHold(tx as never, row.id, 'ipos', { status: target }, { honourScraperLock: true });
    if (dropped.length > 0) return { provenanceRowsRefreshed: 0, held: true };
    await tx.update(ipos).set({ status: target as never, updatedAt: sql`now()` }).where(eq(ipos.id, row.id));
    const lineage = JSON.stringify(statusFlipLineage(row.status, target));
    const res = await tx.execute(sql`
      UPDATE field_sources
         SET previous_value = ${row.status}, previous_source = source, updated_at = now(),
             updated_by = 'SYSTEM_STATUS_UPDATER',
             data_lineage = COALESCE(data_lineage, '{}'::jsonb) || ${lineage}::jsonb
       WHERE ipo_id = ${row.id} AND table_name = 'ipos' AND row_key = '' AND field_name = 'status'
         AND source <> 'ADMIN'
      RETURNING id`);
    const rows = (res as { rows?: unknown[] }).rows ?? (res as unknown as unknown[]);
    return { provenanceRowsRefreshed: Array.isArray(rows) ? rows.length : 0 };
  });
};

export interface StatusUpdateResult {
  /** Flips whose status field_sources row got its time and previous value refreshed. */
  statusProvenanceRefreshed: number;
  /** Flips that found no refreshable row (an old row with none, or an ADMIN row). Nothing is created or guessed. */
  statusProvenanceMissing: number;
  /** Flips whose transaction failed; the loop carried on. */
  failedFlips: number;
  upcomingToOpen: number;
  openToClosed: number;
  closedToListed: number;
  total: number;
  /** #1256: backward moves the ladder computed but refused (no newer exchange window, no ADMIN). */
  refusedBackward: number;
  /**
   * Pages actually refreshed for this batch of transitions.
   *
   * Reported next to `total` ON PURPOSE: the scraper logs this whole result
   * object every cycle, so `total: 3, pagesRevalidated: 0` is a visible
   * mismatch in a line a human already reads. Without it, a transition whose
   * page was never refreshed leaves no trace anywhere — which is exactly how
   * this defect survived: nothing in the database is wrong, so no data audit
   * could ever have found it.
   */
  pagesRevalidated: number;
  /** Held statuses the dates no longer support; nothing was written for these. */
  heldContradictions: HeldStatusContradiction[];
  updatedIPOs: {
    id: string;
    companyName: string;
    oldStatus: string;
    newStatus: string;
  }[];
}

/**
 * Pure state machine: given an IPO's dates and today's date (YYYY-MM-DD),
 * return the status the IPO SHOULD have, or null if there isn't enough date
 * information to decide (leave the row as-is).
 *
 * Precedence (highest first):
 *  - LISTED   — listing_date has arrived (<= today)
 *  - CLOSED   — bidding window has passed (close_date < today) and not yet listed
 *  - OPEN     — within the bidding window (open_date <= today <= close_date)
 *  - UPCOMING — open_date is still in the future
 *
 * This deliberately fixes the gaps the partial earlier logic had (GitHub #4/#6):
 *  - a future listing_date no longer marks a row LISTED prematurely
 *  - an UPCOMING whose whole window has passed transitions to CLOSED/LISTED
 *  - an OPEN that already has a listing_date transitions to LISTED
 */
export function computeTargetStatus(
  dates: { openDate: string | null; closeDate: string | null; listingDate: string | null },
  today: string,
  listingEvidence = true
): IPOStatus | null {
  const { openDate, closeDate, listingDate } = dates;

  // OD-190: a listing date alone (a website's tentative date) never makes an IPO LISTED.
  if (listingDate && listingDate <= today && listingEvidence) return 'LISTED';
  // A46-W6: a passed listing date that only a website stated never decides CLOSED; only a close date that has passed does.
  // With no close date the ladder below reads OPEN (open date arrived), never CLOSED while bidding may still be open.
  if (closeDate && closeDate < today) return 'CLOSED';
  if (openDate && openDate <= today && (!closeDate || closeDate >= today)) return 'OPEN';
  if (openDate && openDate > today) return 'UPCOMING';
  return null;
}

/**
 * Apply computeTargetStatus to every non-locked IPO, persist the rows whose
 * status changed, and invalidate their caches.
 */
/**
 * Refresh the pages a reader actually sees after a status flip.
 *
 * Separated from `updateIPOStatuses` so it is testable without a database:
 * the same reason `revalidateForSlugs` takes its own dependencies.
 *
 * Deliberately never throws. By the time this runs the transition is already
 * committed, so a failed refresh means the page waits out its timer — which is
 * exactly the behaviour before this existed. Throwing would abort the rest of
 * the status update and lose the report the caller returns.
 */
export async function revalidateAfterStatusChange(
  slugs: string[],
  deps: { redis: { del(key: string): Promise<unknown> }; revalidatePath: (path: string) => void }
): Promise<number> {
  if (slugs.length === 0) return 0;
  try {
    const outcome = await revalidateForSlugs(slugs, deps);
    return outcome.revalidated;
  } catch (error) {
    console.error('[Status Updater] page revalidation failed (non-fatal):', error);
    return 0;
  }
}

/** OD-190: the target status, with LISTED only where the listing date has evidence behind it. */
async function resolveTargetStatus(
  r: { id: string; status: unknown; openDate: string | null; closeDate: string | null; listingDate: string | null },
  today: string,
  loadListingEvidence: ListingEvidenceLoader
): Promise<IPOStatus | null> {
  const dates = { openDate: r.openDate, closeDate: r.closeDate, listingDate: r.listingDate };
  const target = computeTargetStatus(dates, today);
  if (target === 'LISTED' && r.status !== 'LISTED' && !(await loadListingEvidence(r.id, r.listingDate, today, r.closeDate, { openDate: r.openDate, status: String(r.status) }))) {
    return computeTargetStatus(dates, today, false);
  }
  return target;
}

export async function updateIPOStatuses(
  deps?: { revalidatePath?: (path: string) => void; now?: Date; loadEvidence?: StatusEvidenceLoader; loadListingEvidence?: ListingEvidenceLoader; writeFlip?: StatusFlipWriter; loadHeld?: HeldStatusLoader }
): Promise<StatusUpdateResult> {
  console.log('[Status Updater] Starting status update...');

  const db = await getDb();
  const redis = getRedisClient();
  const conflictsRepo = new DataConflictsRepository(db, redis);
  const now = deps?.now ?? new Date();
  // GitHub #682: open_date/close_date/listing_date are IST calendar dates;
  // the UTC calendar day was wrong for up to 5h30m a day (00:00-05:30 IST).
  const today = istDateIso(now);
  const loadEvidence = deps?.loadEvidence ?? dbEvidenceLoader(db);
  const loadListingEvidence = deps?.loadListingEvidence ?? dbListingEvidenceLoader(db);

  const rows = await db
    .select({
      id: ipos.id,
      slug: ipos.slug,
      companyName: ipos.companyName,
      status: ipos.status,
      openDate: ipos.openDate,
      closeDate: ipos.closeDate,
      listingDate: ipos.listingDate,
      ...scraperWriteBlockColumns(ipos),
    })
    .from(ipos);
  const held = await (deps?.loadHeld ?? dbHeldStatusLoader(db))();
  const heldContradictions: HeldStatusContradiction[] = [];
  const contradiction = (r: (typeof rows)[number], byDates: string) =>
    heldContradictions.push({ id: r.id, slug: r.slug, companyName: r.companyName, held: r.status, byDates, wholeIpo: r.scraperLocked === true });

  const updatedIPOs: StatusUpdateResult['updatedIPOs'] = [];
  const changedSlugs: { slug: string; id: string }[] = [];
  let pagesRevalidated = 0;
  let refusedBackward = 0;
  let statusProvenanceRefreshed = 0;
  let statusProvenanceMissing = 0;
  let failedFlips = 0;

  for (const r of rows) {
    if (isHiddenIpo(r)) continue; // a hidden row (§9.2 item 23)
    if (isTerminalStatus(r.status)) continue; // W-41: never downgrade WITHDRAWN/POSTPONED
    const target = await resolveTargetStatus(r, today, loadListingEvidence);
    if (r.status === 'LISTED' && r.listingDate && r.listingDate <= today) continue; // a lost witness never walks a LISTED row back
    if (!target || target === r.status) continue;
    // A manual lock or an admin-held status is kept; the dates no longer supporting it is reported.
    if (scraperWriteBlocked(r) || held.has(r.id)) {
      contradiction(r, target);
      continue;
    }

    // #1256: spec row 8 — never regress without a newer exchange window (OD-83) or an ADMIN row.
    if (isBackwardMove(r.status, target)) {
      const decision = decideBackwardMove(
        r.status,
        target,
        { openDate: r.openDate, closeDate: r.closeDate, listingDate: r.listingDate },
        await loadEvidence(r.id)
      );
      // `=== false`, not `!allowed`: scraper/tsconfig.json compiles this file without strictNullChecks,
      // where truthiness does not narrow the union and `.cause` fails to type-check (PR #1260 CI).
      if (decision.allowed === false) {
        refusedBackward++;
        console.warn(
          `[Status Updater] refuse_backward_transition: ${r.companyName} (${r.id}) ${r.status} -> ${target} refused — ${decision.cause}`
        );
        continue;
      }
      console.log(
        `[Status Updater] backward_transition_allowed: ${r.companyName} (${r.id}) ${r.status} -> ${target} — ${decision.reason}`
      );
    }

    // T-328: refuse to flip status when the field driving this transition
    // has an unresolved HIGH_VALUE dispute for this IPO — belt-and-suspenders
    // alongside the scraper-side HOLD (data-consolidation-service.ts).
    const drivingField = getTransitionDrivingField(r.status as IPOStatus, target);
    if (drivingField) {
      const unresolved = await conflictsRepo.findUnresolvedForIPO(r.id);
      if (isTransitionHeld(drivingField, unresolved)) {
        const disputed = unresolved.find((c) => c.fieldName === drivingField && isBehaviourConflict(c))!;
        console.warn(
          `[Status Updater] hold_status_transition: ${r.companyName} (${r.id}) ${r.status} -> ${target} held — ${drivingField} disputed (${disputed.source1}="${disputed.value1}" vs ${disputed.source2}="${disputed.value2}")`
        );
        continue;
      }
    }

    try {
      const wrote = await (deps?.writeFlip ?? dbStatusFlipWriter)(db, { id: r.id, status: r.status }, target);
      if (wrote.held) {
        contradiction(r, target);
        continue;
      }
      if (wrote.provenanceRowsRefreshed > 0) statusProvenanceRefreshed++;
      else statusProvenanceMissing++;
    } catch (error) {
      failedFlips++;
      console.error(`[Status Updater] flip failed, nothing written: ${r.companyName} (${r.id}) ${r.status} → ${target}:`, error);
      continue;
    }
    updatedIPOs.push({ id: r.id, companyName: r.companyName, oldStatus: r.status, newStatus: target });
    changedSlugs.push({ slug: r.slug, id: r.id });
    console.log(`[Status Updater] ${r.status} → ${target}: ${r.companyName}`);
  }

  // Invalidate caches for changed IPOs + the list caches
  if (changedSlugs.length > 0) {
    for (const { slug, id } of changedSlugs) {
      try {
        await redis.del(getIPOBySlugKey(slug));
        await redis.del(getIPOByIdKey(id));
      } catch (error) {
        console.error(`[Status Updater] Cache invalidation failed for ${slug}:`, error);
      }
    }
    await clearListCachesAfterStatusChange(redis);

    // Item 21: clearing Redis is the DATA layer only. The pages are statically
    // generated on a timer (CacheTTL.IPO_LISTINGS is commented "matches page
    // ISR revalidation"), so the rendered HTML keeps being served until that
    // timer expires regardless of what Redis holds. An IPO would close, the
    // database would say CLOSED within the minute, and the site would keep
    // telling readers it was OPEN for up to another fifteen minutes.
    //
    // This was the one write path that never reached the refresh mechanism
    // item 21 built, and it is the most visible change on the page. It could
    // not reach it from outside: the scraper marks IPOs touched in memory in
    // its OWN process, while the transition is applied here, in the web app,
    // behind /api/admin/status/update.
    //
    // `revalidatePath` is injected rather than imported so this service stays
    // callable from scripts and tests that have no Next request context; the
    // route supplies the real one.
    if (deps?.revalidatePath) {
      pagesRevalidated = await revalidateAfterStatusChange(
        changedSlugs.map((c) => c.slug),
        { redis, revalidatePath: deps.revalidatePath }
      );
    }
  }

  const countTransition = (from: string, to: string) =>
    updatedIPOs.filter((u) => u.oldStatus === from && u.newStatus === to).length;

  const result: StatusUpdateResult = {
    statusProvenanceRefreshed,
    statusProvenanceMissing,
    failedFlips,
    upcomingToOpen: countTransition('UPCOMING', 'OPEN'),
    openToClosed: countTransition('OPEN', 'CLOSED'),
    closedToListed: countTransition('CLOSED', 'LISTED'),
    total: updatedIPOs.length,
    refusedBackward,
    pagesRevalidated,
    heldContradictions,
    updatedIPOs,
  };

  console.log('[Status Updater] Completed:', { total: result.total, refusedBackward, statusProvenanceRefreshed, statusProvenanceMissing, failedFlips, istDay: today });
  return result;
}

/**
 * Count IPOs whose stored status differs from their computed target status
 * (i.e. how many updateIPOStatuses would change), for monitoring. Read-only.
 */
export async function getOutdatedStatusCount(now: Date = new Date(), deps?: { loadListingEvidence?: ListingEvidenceLoader; loadHeld?: HeldStatusLoader }): Promise<{
  upcomingToOpen: number;
  openToClosed: number;
  closedToListed: number;
  total: number;
}> {
  const db = await getDb();
  // GitHub #682: same IST-day fix as updateIPOStatuses — this must agree with
  // it or the monitor and the writer disagree about what's "outdated".
  const today = istDateIso(now);

  const loadListingEvidence = deps?.loadListingEvidence ?? dbListingEvidenceLoader(db);
  const held = await (deps?.loadHeld ?? dbHeldStatusLoader(db))();
  const rows = await db
    .select({
      id: ipos.id,
      status: ipos.status,
      openDate: ipos.openDate,
      closeDate: ipos.closeDate,
      listingDate: ipos.listingDate,
      ...scraperWriteBlockColumns(ipos),
    })
    .from(ipos);

  let upcomingToOpen = 0;
  let openToClosed = 0;
  let closedToListed = 0;
  let total = 0;

  for (const r of rows) {
    if (scraperWriteBlocked(r) || held.has(r.id)) continue;
    if (isTerminalStatus(r.status)) continue; // W-41: terminal rows are not "outdated"
    const target = await resolveTargetStatus(r, today, loadListingEvidence);
    if (r.status === 'LISTED' && r.listingDate && r.listingDate <= today) continue; // a lost witness never walks a LISTED row back
    if (!target || target === r.status) continue;
    total++;
    if (r.status === 'UPCOMING' && target === 'OPEN') upcomingToOpen++;
    else if (r.status === 'OPEN' && target === 'CLOSED') openToClosed++;
    else if (r.status === 'CLOSED' && target === 'LISTED') closedToListed++;
  }

  return { upcomingToOpen, openToClosed, closedToListed, total };
}
