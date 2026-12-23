import logger from '../utils/logger.js';
import { valuesEqualForWrite } from './write-value-equality.js';

/** Carried in the message, so it survives the orchestrator's `skipReason` string. */
export const ROW_REREAD_FAILED = 'ROW_REREAD_FAILED';

export class RowRereadFailedError extends Error {
  constructor(ipoId: string, cause: unknown) {
    const why = cause instanceof Error ? `${cause.message}${cause.cause instanceof Error ? `: ${cause.cause.message}` : ''}` : String(cause);
    super(`${ROW_REREAD_FAILED}: ipo ${ipoId} not written, its row could not be re-read (${why})`, { cause });
    this.name = 'RowRereadFailedError';
  }
}

/**
 * The row as the database holds it now, for a writer about to update it.
 *
 * Identity resolution answers from a cache up to 900 s old (IPO_DETAIL), so no update is built on that
 * copy (E-exchange-size-stale-blank). A failed read throws: the write is skipped and the caller counts
 * the record as failed, rather than writing from the old copy (E-kept-fields-write-back).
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
    const failure = new RowRereadFailedError(resolved.id, error);
    logger.error({ ipoId: resolved.id, error: failure.message }, '[stale-row] uncached read of the IPO row failed - write skipped');
    throw failure;
  }
}

/**
 * The update without the values the write merely KEPT (E-kept-fields-write-back).
 *
 * Another writer can store a newer value between the fresh read and this write, so a column is SET only
 * when this write changes it against the row as read. Runs inside the repository, after its own checks.
 */
export function keptValuesOmitter(row: Record<string, unknown>) {
  return (patch: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(patch).filter(([field, value]) => value === undefined || !valuesEqualForWrite(value, row[field], field))
    );
}
