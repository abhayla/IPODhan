/**
 * Applies the MERGE verdicts of an identity-twin plan (E-A36g). Used by the daily duplicate sweep
 * and by the repair CLI so both go through the same gate: every pair is first dry-run through
 * IPORepository.mergeDuplicateInto (its refusal turns the pair into a reported REFUSED, never a
 * forced merge), then applied. It NEVER passes setIssueSize, so no ADMIN value is written and no
 * source is overridden. Every applied merge posts to the Notifier (spec 2.3.3.3, OD-38).
 */
import type { TwinPair } from './identity-twin-plan.js';

export interface TwinMergeRepo {
  mergeDuplicateInto(
    keepId: string,
    dropId: string,
    opts: Record<string, unknown>
  ): Promise<unknown>;
}

/**
 * Child tables whose rows the merge deletes with the dropped row and that carry nothing a reader sees
 * (provenance, plans, logs, derived scores). ipo_details (address, compliance officer, fresh and OFS,
 * allotment and refund dates) and ipo_demand_graph are NOT safe: the merge carries only ipos columns, so
 * deleting the dropped row's details or demand graph takes them off the page (P-5 review). ipo_scores is
 * derived and recomputed for the survivor, but readers do see it. Any OTHER table the
 * dry run lists under toDelete with a count above 0 (subscriptions, listing_performance, financial_data,
 * documents ...) makes the pair a HOLD: a merge never takes reader-facing data off the page (OD-209).
 * Fail closed: an unknown table holds the pair.
 */
export const SAFE_TO_DELETE_TABLES: ReadonlySet<string> = new Set([
  'ipo_scores',
  'document_fetch_state',
  'extraction_logs',
  'field_protection_metadata',
  'field_sources',
  'field_sources_retired',
  'data_conflicts',
  'field_extraction_failures',
  'ipo_field_plan',
  'ipo_pipeline_steps',
  'field_source_overrides',
  'closed_ipo_resourcing',
  // Shadow and queue records of the identity work: no reader sees them, and the unmerge restores them.
  'identity_observations',
  'identity_link_verdicts',
  'identity_holds',
  // Re-read from the exchange files for the surviving row by the next listing run; the unmerge restores them.
  'listing_daily_closes',
]);

/** Reader-facing tables the dry run says would be deleted, with counts; empty when the plan is unreadable-safe. */
export function readerFacingDeletes(dryRun: unknown): { table: string; count: number }[] | null {
  const list = (dryRun as { toDelete?: unknown } | null)?.toDelete;
  if (!Array.isArray(list)) return null;
  return list
    .filter((x) => x && typeof x.table === 'string' && Number(x.count) > 0 && !SAFE_TO_DELETE_TABLES.has(x.table))
    .map((x) => ({ table: x.table as string, count: Number(x.count) }));
}

export interface TwinApplyOutcome {
  keepSlug: string;
  dropSlug: string;
  result: 'MERGED' | 'REFUSED' | 'FAILED' | 'SKIPPED_VERDICT' | 'HELD_CHILD_DATA';
  detail: string;
}

export interface TwinApplyDeps {
  repo: TwinMergeRepo;
  notify: (title: string, body: string) => void;
  mergedBy: string;
  allowProd: boolean;
  planManifest?: unknown;
  isRelaunchDocumentField?: (table: string, field: string) => boolean;
  /** OD-233: extra options for every merge call (the typo-twin sweep passes `{ typoTwin: true }`). */
  mergeOpts?: Record<string, unknown>;
  /**
   * OD-233: a last check on the dry run before the write. A string holds the pair (named, owner notified, nothing
   * written); null lets it merge. A throw holds the pair too (fail closed).
   */
  holdCheck?: (dryRun: unknown, pair: TwinPair) => Promise<string | null>;
  /** Owner-notice sentence for an applied merge; the default describes an identity twin. */
  mergedNote?: (pair: TwinPair) => string;
}

export async function applyTwinPairs(pairs: TwinPair[], deps: TwinApplyDeps): Promise<TwinApplyOutcome[]> {
  const out: TwinApplyOutcome[] = [];
  const base = {
    forceDifferentName: true,
    skipUnsourcedCarry: true,
    planManifest: deps.planManifest,
    isRelaunchDocumentField: deps.isRelaunchDocumentField,
    ...(deps.mergeOpts ?? {}),
  };
  for (const p of pairs) {
    if (p.verdict !== 'MERGE') {
      out.push({ keepSlug: p.keepSlug, dropSlug: p.dropSlug, result: 'SKIPPED_VERDICT', detail: `${p.verdict}: ${p.reason}` });
      if (p.verdict === 'HOLD') deps.notify(`IPO merge held: /${p.dropSlug} and /${p.keepSlug}`, `${p.key}: ${p.reason}`);
      continue;
    }
    const own = { ...base, ...(p.proof ? { proof: p.proof } : {}), ...(p.correctedName ? { correctedName: p.correctedName } : {}), ...(p.takeOlderSlug ? { takeOlderSlug: true } : {}), ...(p.moveChildRows ? { moveChildRows: true } : {}) };
    let dry: unknown;
    try {
      dry = await deps.repo.mergeDuplicateInto(p.keepId, p.dropId, { ...own, apply: false });
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      out.push({ keepSlug: p.keepSlug, dropSlug: p.dropSlug, result: 'REFUSED', detail });
      deps.notify(`IPO merge refused: /${p.dropSlug} into /${p.keepSlug}`, `${p.key}: ${detail}. Nothing was written.`);
      continue;
    }
    const lost = readerFacingDeletes(dry);
    if (lost === null || lost.length > 0) {
      const detail = lost === null ? 'the dry run did not list what it would delete' : `would delete reader-facing rows: ${lost.map((x) => `${x.table} x${x.count}`).join(', ')}`;
      out.push({ keepSlug: p.keepSlug, dropSlug: p.dropSlug, result: 'HELD_CHILD_DATA', detail });
      deps.notify(`IPO merge held: /${p.dropSlug} into /${p.keepSlug}`, `${p.key}: ${detail}. Nothing was written.`);
      continue;
    }
    if (deps.holdCheck) {
      let held: string | null;
      try {
        held = await deps.holdCheck(dry, p);
      } catch (e) {
        held = `the pre-merge check failed (${e instanceof Error ? e.message : String(e)})`;
      }
      if (held !== null) {
        out.push({ keepSlug: p.keepSlug, dropSlug: p.dropSlug, result: 'HELD_CHILD_DATA', detail: held });
        deps.notify(`IPO merge held: /${p.dropSlug} into /${p.keepSlug}`, `${p.key}: ${held}. Nothing was written.`);
        continue;
      }
    }
    try {
      await deps.repo.mergeDuplicateInto(p.keepId, p.dropId, {
        ...own,
        apply: true,
        allowProd: deps.allowProd,
        mergedBy: deps.mergedBy,
      });
      deps.notify(
        // OD-253: named as the retired link into the one that stays.
        p.takeOlderSlug ? `IPO merged: /${p.keepSlug} into /${p.dropSlug}` : `IPO merged: /${p.dropSlug} into /${p.keepSlug}`,
        `${deps.mergedNote ? deps.mergedNote(p) : `Same ${p.key}, same open date, issue sizes agree (no size override).`} Logged in ipo_merge_log. Undo: repair-merge-duplicate-ipo.ts --unmerge.`
      );
      out.push({ keepSlug: p.keepSlug, dropSlug: p.dropSlug, result: 'MERGED', detail: 'merged' });
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      out.push({ keepSlug: p.keepSlug, dropSlug: p.dropSlug, result: 'FAILED', detail });
      deps.notify(`IPO merge FAILED: /${p.dropSlug} into /${p.keepSlug}`, `${p.key}: ${detail}. Check ipo_merge_log before retrying.`);
    }
  }
  return out;
}
