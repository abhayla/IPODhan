/**
 * Records the field-extraction failures a gate refusal held back for an IPO that had no row yet
 * (E-A36b, follow-up of A36). `field_extraction_failures.ipo_id` is a uuid foreign key, so while an IPO
 * is created from this very write the refusal is carried as `ConsolidationResult.deferredFailures` and
 * recorded here, with the created row's id, by every door that creates an IPO (the orchestrator create
 * branch and the opening-day writer). Best effort: a failed insert is logged with its cause and never
 * fails or rolls back the create.
 */
import { logger } from '../utils/logger.js';
import type { DeferredFailureRecord } from './data-consolidation-service.js';

export interface FailureRecorder {
  recordFailure(input: Record<string, any>): Promise<unknown>;
}

export async function recordDeferredFailures(
  repository: FailureRecorder | undefined,
  createdIpoId: string,
  deferred: readonly DeferredFailureRecord[] | undefined
): Promise<number> {
  if (!deferred || deferred.length === 0) return 0;
  if (!repository) {
    logUndelivered(deferred, 'no failures repository wired');
    return 0;
  }
  let recorded = 0;
  for (const record of deferred) {
    try {
      await repository.recordFailure({ ipoId: createdIpoId, ...record });
      recorded++;
    } catch (error) {
      logger.error(
        {
          ipoId: createdIpoId,
          tableName: record.tableName,
          fieldName: record.fieldName,
          ruleId: record.ruleId,
          cause: record.cause,
          error: error instanceof Error ? error.message : String(error),
        },
        '[new-ipo-failure-records] could not record a deferred field-extraction failure'
      );
    }
  }
  if (recorded > 0) {
    logger.info({ ipoId: createdIpoId, recorded, held: deferred.length }, `[new-ipo-failure-records] recorded ${recorded} deferred failures`);
  }
  return recorded;
}

/** A create that threw or was skipped drops its held refusals: say so, with the rule and cause of each. */
export function logUndeliveredFailures(deferred: readonly DeferredFailureRecord[] | undefined, why: string): void {
  if (deferred && deferred.length > 0) logUndelivered(deferred, why);
}

function logUndelivered(deferred: readonly DeferredFailureRecord[], why: string): void {
  logger.warn(
    { why, refused: deferred.map((d) => ({ fieldName: d.fieldName, ruleId: d.ruleId, cause: d.cause })) },
    '[new-ipo-failure-records] field refusals for an IPO that was not created were not recorded'
  );
}
