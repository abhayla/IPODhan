/**
 * Pure fresh + OFS arithmetic shared by the filing persister and the DOC walk (A16, F-51).
 * Imports nothing: the walk's doc fetcher must not reach a DB client (scripts/ci/require-db-writer-guard.mjs).
 */
export const FRESH_OFS_TOLERANCE = 0.005;

/** A single fresh or OFS leg can never exceed the whole issue (A16, F-51). */
export function legExceedsWholeIssue(leg: number, total: number): boolean {
  return Number.isFinite(leg) && Number.isFinite(total) && total > 0 && leg > total * (1 + FRESH_OFS_TOLERANCE);
}
