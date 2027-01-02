/**
 * Financial Data Repository
 *
 * Handles financial data access with upsert operations.
 * Implements caching for frequently accessed financial metrics.
 */
import type { EntityBasis, KpiStamp, PeriodStamps, StampField } from '../utils/kpi-period';

import { filterPatchUnderHold } from '../services/field-hold';
import { logger } from '../logger';
import { fitNumericColumns } from '../utils/numeric-fit';
import { eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type Redis from 'ioredis';
import { BaseRepository } from './base-repository';
import { financialData } from '../db/schema';
import type * as schema from '../db/schema';
import { CacheTTL, getFinancialDataKey } from '../cache/cache-keys';
import { DatabaseError } from '../errors/repository-errors';
import type {
  FinancialData,
  FinancialDataInsert,
  IFinancialDataRepository,
} from './types';

export class FinancialDataRepository
  extends BaseRepository
  implements IFinancialDataRepository
{
  constructor(db: NodePgDatabase<typeof schema>, redis: Redis) {
    super(db, redis);
  }

  /**
   * Find financial data for an IPO
   */
  async findByIPO(ipoId: string): Promise<FinancialData | null> {
    const cacheKey = getFinancialDataKey(ipoId);

    return this.getFromCache(
      cacheKey,
      async () => {
        try {
          const [data] = await this.db
            .select()
            .from(financialData)
            .where(eq(financialData.ipoId, ipoId))
            .limit(1);

          return data || null;
        } catch (error) {
          throw new DatabaseError(
            `Failed to fetch financial data for IPO: ${ipoId}`,
            undefined,
            error
          );
        }
      },
      CacheTTL.FINANCIAL_DATA
    );
  }

  /**
   * Merge fiscal-year stamps into `kpi_periods`; a row that does not exist is left missing.
   *
   * A stamp is taken only when it names the value the column holds, and never over a matching stamp that is admin-saved
   * or names a later year: either would hide or relabel a correct figure (E-kpi-persister-stamp-blanks).
   */
  async stampKpiPeriods(ipoId: string, periods: PeriodStamps): Promise<void> {
    const entries = Object.entries(periods) as Array<[StampField, KpiStamp]>;
    if (entries.length === 0) return;
    const current = sql`coalesce(${financialData.kpiPeriods}, '{}'::jsonb)`;
    const merged = entries.reduce((acc, [field, stamp]) => {
      const column = financialData[field];
      const name = sql`${field}::text`;
      const namesStoredValue = sql`abs(${column} - ${stamp.v}::numeric) < 0.005`;
      const keepExisting = sql`coalesce(abs((${current} -> ${name} ->> 'v')::numeric - ${column}) < 0.005
        and coalesce((${current} -> ${name} ->> 'fy')::int > ${stamp.fy}::int, true), false)`;
      return sql`${acc} || case when ${namesStoredValue} and not ${keepExisting}
        then jsonb_build_object(${name}, ${JSON.stringify(stamp)}::jsonb) else '{}'::jsonb end`;
    }, current);
    try {
      await this.db.update(financialData).set({ kpiPeriods: merged }).where(eq(financialData.ipoId, ipoId));
      await this.deleteCache(getFinancialDataKey(ipoId));
    } catch (error) {
      throw new DatabaseError('Failed to stamp financial data periods', undefined, error);
    }
  }

  /** Keep the filing's predecessor statement in `kpi_periods`, beside the stamps already there. */
  async setEntityBasis(ipoId: string, entityBasis: EntityBasis): Promise<void> {
    const patch = JSON.stringify({ entityBasis });
    try {
      await this.db
        .insert(financialData)
        .values({ ipoId, kpiPeriods: { entityBasis } })
        .onConflictDoUpdate({
          target: financialData.ipoId,
          set: { kpiPeriods: sql`coalesce(${financialData.kpiPeriods}, '{}'::jsonb) || ${patch}::jsonb` },
        });
      await this.deleteCache(getFinancialDataKey(ipoId));
    } catch (error) {
      throw new DatabaseError('Failed to store the predecessor statement', undefined, error);
    }
  }

  /** Take the predecessor statement out of `kpi_periods`, leaving the stamps. */
  async clearEntityBasis(ipoId: string): Promise<void> {
    try {
      await this.db
        .update(financialData)
        .set({ kpiPeriods: sql`${financialData.kpiPeriods} - 'entityBasis'` })
        .where(eq(financialData.ipoId, ipoId));
      await this.deleteCache(getFinancialDataKey(ipoId));
    } catch (error) {
      throw new DatabaseError('Failed to clear the predecessor statement', undefined, error);
    }
  }

  /**
   * Create or update financial data for an IPO
   */
  async upsert(data: FinancialDataInsert): Promise<FinancialData> {
    const { fitted, dropped } = fitNumericColumns(financialData, data);
    if (dropped.length > 0) {
      logger.warn({ ipoId: data.ipoId, dropped }, 'financial_data: figure too large for its column, not saved');
    }
    data = fitted;
    try {
      // §9.2 item 19: the conflict-update never replaces an admin-held financial_data field; the
      // hold is re-read under the ipos row lock inside this transaction (field-hold.ts).
      const result = await this.db.transaction(async (tx) => {
        const { patch, hold } = await filterPatchUnderHold(tx as never, data.ipoId, 'financial_data', data as Record<string, unknown>);
        // §9.2 item 23 (OD-151): a hidden IPO's row is left as stored (no insert, no update).
        if (hold?.hidden) {
          const [cur] = await tx.select().from(financialData).where(eq(financialData.ipoId, data.ipoId)).limit(1);
          return cur as FinancialData;
        }
        const [row] = await tx
          .insert(financialData)
          .values(data)
          .onConflictDoUpdate({
            target: financialData.ipoId,
            set: patch as Partial<FinancialDataInsert>,
          })
          .returning();
        return row;
      });

      // Invalidate cache
      await this.deleteCache(getFinancialDataKey(data.ipoId));

      return result;
    } catch (error) {
      throw new DatabaseError(
        'Failed to upsert financial data',
        undefined,
        error
      );
    }
  }

  /**
   * Delete financial data for an IPO
   */
  async delete(ipoId: string): Promise<void> {
    try {
      await this.db
        .delete(financialData)
        .where(eq(financialData.ipoId, ipoId));

      // Invalidate cache
      await this.deleteCache(getFinancialDataKey(ipoId));
    } catch (error) {
      throw new DatabaseError(
        `Failed to delete financial data for IPO: ${ipoId}`,
        undefined,
        error
      );
    }
  }
}
