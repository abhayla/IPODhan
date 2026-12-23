// One decision, shared by the daily closed-row reconcile and the hand tools: which stored Chittorgarh page links
// may NOT be used to write a value (E1674, OD-204). The link check of PR 1652 only detected a bad link; every later
// step still read the page and wrote from it. A row whose link the check could not prove is skipped by every step.
import type { LinkedPageDecision, LinkedPageVerdict } from './linked-page-check.js';

/**
 * Verdicts that stop every value write: the page may not be the row's own (name differs and the window does not agree,
 * two rows hold the page, a name that folds to nothing cannot be checked, or a same-name relaunch page exists and the window
 * does not agree). LINK_RENAMED is NOT here: it is not proven safe, and the verdict count is how it is measured (E1674 design, OD-204 answer states).
 */
export const UNSAFE_LINK_VERDICTS: ReadonlySet<LinkedPageVerdict> = new Set<LinkedPageVerdict>(['LINK_NAME_MISMATCH', 'LINK_PAGE_SHARED', 'NAME_UNCHECKABLE', 'LINK_NAMESAKE_WINDOW', 'LINK_SCORE_FAIL', 'LINK_NEVER_JUDGED', 'NO_SECOND_SOURCE']);

/** The slugs of rows whose stored link failed the check. */
export function unsafeLinkSlugs(checks: ReadonlyArray<Pick<LinkedPageDecision, 'row' | 'verdict'>>): ReadonlySet<string> {
  return new Set(checks.filter((c) => UNSAFE_LINK_VERDICTS.has(c.verdict)).map((c) => c.row.slug));
}

/** How many rows the counts say are unsafe, summed over UNSAFE_LINK_VERDICTS (never a hand-written list, so a new verdict cannot desynchronise the set-size self-check). */
export function unsafeVerdictCount(counts: Record<LinkedPageVerdict, number>): number {
  let n = 0;
  for (const v of UNSAFE_LINK_VERDICTS) n += counts[v];
  return n;
}

/** Count per verdict, every verdict always present. Does not call `unsafeLinkSlugs`, so the two can be checked against each other. */
export function countLinkVerdicts(checks: ReadonlyArray<Pick<LinkedPageDecision, 'verdict'>>): Record<LinkedPageVerdict, number> {
  const counts: Record<LinkedPageVerdict, number> = {
    LINK_OK: 0, LINK_RENAMED: 0, LINK_NAME_MISMATCH: 0, LINK_PAGE_SHARED: 0, NAME_UNCHECKABLE: 0, PAGE_NOT_IN_LIST: 0, LINK_NAMESAKE_WINDOW: 0, LINK_SCORE_FAIL: 0, LINK_NEVER_JUDGED: 0, NO_SECOND_SOURCE: 0,
  };
  for (const c of checks) counts[c.verdict]++;
  return counts;
}

/** Fails closed: a step called without the set must throw, never treat the missing set as "nothing unsafe". */
export function requireSkipSlugs(skipSlugs: ReadonlySet<string> | undefined, step: string): ReadonlySet<string> {
  if (!(skipSlugs instanceof Set)) throw new Error(`${step}: skipSlugs is required (the unsafe-link set); refusing to write from pages whose link was not checked`);
  return skipSlugs;
}
