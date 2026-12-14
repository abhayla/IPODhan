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

export interface TwinApplyOutcome {
  keepSlug: string;
  dropSlug: string;
  result: 'MERGED' | 'REFUSED' | 'FAILED' | 'SKIPPED_VERDICT';
  detail: string;
}

export interface TwinApplyDeps {
  repo: TwinMergeRepo;
  notify: (title: string, body: string) => void;
  mergedBy: string;
  allowProd: boolean;
  planManifest?: unknown;
  isRelaunchDocumentField?: (table: string, field: string) => boolean;
}

export async function applyTwinPairs(pairs: TwinPair[], deps: TwinApplyDeps): Promise<TwinApplyOutcome[]> {
  const out: TwinApplyOutcome[] = [];
  const base = {
    forceDifferentName: true,
    skipUnsourcedCarry: true,
    planManifest: deps.planManifest,
    isRelaunchDocumentField: deps.isRelaunchDocumentField,
  };
  for (const p of pairs) {
    if (p.verdict !== 'MERGE') {
      out.push({ keepSlug: p.keepSlug, dropSlug: p.dropSlug, result: 'SKIPPED_VERDICT', detail: `${p.verdict}: ${p.reason}` });
      if (p.verdict === 'HOLD') deps.notify(`IPO merge held: /${p.dropSlug} and /${p.keepSlug}`, `${p.key}: ${p.reason}`);
      continue;
    }
    try {
      await deps.repo.mergeDuplicateInto(p.keepId, p.dropId, { ...base, apply: false });
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      out.push({ keepSlug: p.keepSlug, dropSlug: p.dropSlug, result: 'REFUSED', detail });
      deps.notify(`IPO merge refused: /${p.dropSlug} into /${p.keepSlug}`, `${p.key}: ${detail}. Nothing was written.`);
      continue;
    }
    try {
      await deps.repo.mergeDuplicateInto(p.keepId, p.dropId, {
        ...base,
        apply: true,
        allowProd: deps.allowProd,
        mergedBy: deps.mergedBy,
      });
      deps.notify(
        `IPO merged: /${p.dropSlug} into /${p.keepSlug}`,
        `Same ${p.key}, same open date, issue sizes agree (no size override). logged in ipo_merge_log. Undo: repair-merge-duplicate-ipo.ts --unmerge.`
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
