/**
 * Regulatory limits (D37): the dated rule rows the write path validates against, read here so
 * a reader-facing page derives from the same rows instead of a constant. The table holds a
 * handful of rows, so there is no cache layer: a new row is visible on the next render.
 */
import { eq } from 'drizzle-orm';
import { BaseRepository } from './base-repository';
import { regulatoryLimits } from '../db/schema';
import type { RegulatoryLimitRow } from '../write-path/regulatory-limits';
import { DatabaseError } from '../errors/repository-errors';

export class RegulatoryLimitsRepository extends BaseRepository {
  async listByRule(ruleKey: string): Promise<RegulatoryLimitRow[]> {
    try {
      const rows = await this.db
        .select()
        .from(regulatoryLimits)
        .where(eq(regulatoryLimits.ruleKey, ruleKey));
      return rows.map((r) => ({
        ruleKey: r.ruleKey,
        segment: r.segment as RegulatoryLimitRow['segment'],
        value: r.value as RegulatoryLimitRow['value'],
        effectiveFrom: r.effectiveFrom,
        effectiveTo: r.effectiveTo,
        verified: r.verified,
        source: r.source,
      }));
    } catch (error) {
      throw new DatabaseError(`Failed to list regulatory limits for ${ruleKey}`, undefined, error);
    }
  }
}
