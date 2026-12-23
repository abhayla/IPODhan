import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { FinancialStatementsRepository } from '@ipodhan/shared/repositories/financial-statements-repository';
import { logger } from '@/lib/logger';

/** An IPO's statement rows for the public financial figures check; empty when they cannot be read. */
export async function statementsOf(ipoId: string) {
  try {
    return await new FinancialStatementsRepository(db, getRedisClient()).listByIpo(ipoId);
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
