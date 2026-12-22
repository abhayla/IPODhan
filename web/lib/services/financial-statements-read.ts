import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { FinancialStatementsRepository } from '@ipodhan/shared/repositories/financial-statements-repository';

/** An IPO's statement rows for the public financial figures check; empty when they cannot be read. */
export async function statementsOf(ipoId: string) {
  try {
    return await new FinancialStatementsRepository(db, getRedisClient()).listByIpo(ipoId);
  } catch {
    return [];
  }
}
