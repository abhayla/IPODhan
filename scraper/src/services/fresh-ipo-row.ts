import logger from '../utils/logger.js';

/**
 * The row as the database holds it now, for a writer about to update it.
 *
 * Identity resolution answers from a cache up to 900 s old (IPO_DETAIL). The update doors write every value
 * consolidation KEPT back to the row, so building on that copy blanks, or puts back, whatever another source
 * stored since (E-exchange-size-stale-blank). A failed read keeps the resolved row and says so.
 */
export async function freshIpoRow<T extends { id: string }>(
  repo: { findByIdUncached?: (id: string) => Promise<unknown> },
  resolved: T | null
): Promise<T | null> {
  if (!resolved || typeof repo.findByIdUncached !== 'function') return resolved;
  try {
    const current = (await repo.findByIdUncached(resolved.id)) as T | null | undefined;
    return current ? { ...resolved, ...current } : resolved;
  } catch (error) {
    logger.warn(
      { ipoId: resolved.id, error: error instanceof Error ? error.message : String(error) },
      'Uncached read of the IPO row failed (non-fatal) - updating from the resolved copy'
    );
    return resolved;
  }
}
