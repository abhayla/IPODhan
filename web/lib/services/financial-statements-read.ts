import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { FinancialStatementsRepository } from '@ipodhan/shared/repositories/financial-statements-repository';
import { logger } from '@/lib/logger';
import { withProvenReturns } from '@ipodhan/shared/utils/stated-returns';

/** An IPO's statement rows for the public financial figures check; empty when they cannot be read. */
export async function statementsOf(ipoId: string, adminHeld?: ReadonlySet<string>) {
  try {
    const repository = new FinancialStatementsRepository(db, getRedisClient());
    // An unproven ROE or RoNW is neither served nor allowed to vouch for another figure.
    return withProvenReturns(await repository.listByIpo(ipoId), await repository.listReturnProofs(ipoId), adminHeld);
  } catch (error) {
    // Without the rows the check cannot refuse a figure they contradict, so the failure must be seen.
    const cause = error instanceof Error ? (error.cause as { message?: string; code?: string } | undefined) : undefined;
    logger.error(
      { ipoId, error: error instanceof Error ? error.message : String(error), cause: cause?.message, code: cause?.code },
      'Financial statement rows could not be read'
    );
    return [];
  }
}
