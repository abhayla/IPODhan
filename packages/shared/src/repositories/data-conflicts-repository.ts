/**
 * Data Conflicts Repository
 * Data access layer for conflict detection and resolution
 * Logs conflicts between different scraper sources for admin review
 */

import { eq, and, isNull, isNotNull, lt, desc, sql } from 'drizzle-orm';
import { SOURCE_CHANGED_OWN_VALUE, UNTRACKED_STORED_VALUE_DIFFERS, SOURCE_NO_LONGER_FIRST, DATE_DIFFERS_SOURCE_ORDER, isAdminOnlyConflict, isBehaviourConflict, isWriterBookkeepingField } from '../utils/conflict-reasons';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Redis } from 'ioredis';
import * as schema from '../db/schema';
import { dataConflicts } from '../db/schema';
import { BaseRepository } from './base-repository';
import { logger } from '../logger';
import type { ScraperSource } from '../db/types';

export interface DataConflictRecord {
  id: string;
  ipoId: string;
  tableName: string;
  rowKey: string;
  fieldName: string;
  source1: ScraperSource;
  value1: string | null;
  source2: ScraperSource;
  value2: string | null;
  resolvedSource: ScraperSource | null;
  resolutionReason: string | null;
  severity: string; // Database column is VARCHAR, not enum
  adminNote: string | null;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  detectedAt: Date;
  createdAt: Date;
  /** OD-90: set only on a corrigendum suggestion row (the document it was read from). */
  documentId?: string | null;
  /** OD-90: {origin, quote, page, ocr, ocrConfidence, exchangeOwned, exchangeValue, storedSource}. */
  evidence?: unknown;
  suggestionKey?: string | null;
}

export interface LogConflictInput {
  ipoId: string;
  tableName: string;
  /** The row's natural key within tableName. Default '' (singleton row) when omitted —
   *  see schema.ts's data_conflicts.rowKey comment for the per-table convention. */
  rowKey?: string;
  fieldName: string;
  source1: ScraperSource;
  value1: string | null;
  source2: ScraperSource;
  value2: string | null;
  resolvedSource?: ScraperSource;
  resolutionReason?: string;
  severity?: 'INFO' | 'WARNING' | 'CRITICAL';
}

export interface ResolveConflictInput {
  resolvedSource: ScraperSource;
  resolutionReason: string;
  resolvedBy: string;
  adminNote?: string;
}

/**
 * W-79 (T-286/P1-2 invariant, reinstated at the repository boundary): a
 * `source1 === source2` row is a self-comparison, never a real conflict --
 * such rows once made up 9,921 of 11,493 data_conflicts rows and flooded the
 * alert channel. The invariant used to live only in each caller's own `if`,
 * so a new call site (W-14) reintroduced the shape undetected. Every write
 * path in this file now checks it directly instead of trusting callers.
 *
 * Returned rather than thrown: no caller reads the resolved
 * DataConflictRecord (every call site is a fire-and-forget `await`, several
 * already wrapped in a non-fatal try/catch for genuine DB errors) -- a thrown
 * error would land in those catch blocks and log as an unexpected failure,
 * which a deliberate, expected refusal is not.
 */
/**
 * OD-75 (owner, 2026-09-23): the ONE same-source row the table accepts — a source changing a value
 * it set earlier, where it has no right to refresh it. The page keeps the old value (OD-73); the
 * admin sees the change under this named reason; it is never alerted (the cross-source
 * disagreement monitor reads only `source1 <> source2` rows). One unresolved row per field
 * (upsert), and it never overwrites an open cross-source dispute for the same field.
 */
export { SOURCE_CHANGED_OWN_VALUE };

/** Is this a same-source row the W-79 invariant must refuse? (Everything but OD-75's named reason.) */
function isRefusedSameSource(input: LogConflictInput): boolean {
  return (
    input.source1 === input.source2 &&
    input.resolutionReason !== SOURCE_CHANGED_OWN_VALUE &&
    input.resolutionReason !== UNTRACKED_STORED_VALUE_DIFFERS
  );
}

export interface SameSourceSkipResult {
  skipped: true;
  reason: 'same_source' | 'behaviour_conflict_open' | 'bookkeeping_field' | 'unnamed_field';
}

/**
 * #818 / F-181: a row this repository never writes, whoever the caller.
 * - `bookkeeping_field`: a column the writer stamps itself (spec §1 class I, no ranking) — its
 *   change is the pipeline clock, never a disagreement (staging: lastScrapedAt DRHP-vs-DRHP rows).
 * - `unnamed_field`: no field name, or the literal 'unknown'. A source-vs-source record must name
 *   the field it disputes. (The OD-90 corrigendum suggestion's `field = unknown` row is written by
 *   `recordCorrigendumSuggestions` directly, with its document and quote, and is not affected.)
 */
function refusedFieldReason(input: LogConflictInput): 'bookkeeping_field' | 'unnamed_field' | null {
  const name = (input.fieldName ?? '').trim();
  if (name === '' || name.toLowerCase() === 'unknown') return 'unnamed_field';
  if (isWriterBookkeepingField(name)) return 'bookkeeping_field';
  return null;
}

export interface ConflictStats {
  total: number;
  unresolved: number;
  resolved: number;
  bySource: Record<string, number>;
  bySeverity: Record<string, number>;
}

/**
 * Repository for data conflict operations
 * Provides conflict detection logging and resolution tracking
 */
export class DataConflictsRepository extends BaseRepository {
  constructor(
    protected db: NodePgDatabase<typeof schema>,
    protected redis: Redis
  ) {
    super(db, redis);
  }

  /**
   * Log a new conflict between sources
   */
  async logConflict(
    input: LogConflictInput
  ): Promise<DataConflictRecord | SameSourceSkipResult> {
    const refusedField = refusedFieldReason(input);
    if (refusedField) {
      logger.warn(
        { ipoId: input.ipoId, tableName: input.tableName, fieldName: input.fieldName, reason: refusedField },
        'data_conflicts: refused row for a bookkeeping or unnamed field (#818)'
      );
      return { skipped: true, reason: refusedField };
    }

    if (isRefusedSameSource(input)) {
      logger.warn(
        { ipoId: input.ipoId, fieldName: input.fieldName, source: input.source1 },
        'data_conflicts: refused same-source row (W-79)'
      );
      return { skipped: true, reason: 'same_source' };
    }

    const rowKey = input.rowKey ?? '';

    const result = await this.executeQuery(
      'logDataConflict',
      async () => {
        return await this.db
          .insert(dataConflicts)
          .values({
            ipoId: input.ipoId,
            tableName: input.tableName,
            rowKey,
            fieldName: input.fieldName,
            source1: input.source1,
            value1: input.value1 || null,
            source2: input.source2,
            value2: input.value2 || null,
            resolvedSource: input.resolvedSource || null,
            resolutionReason: input.resolutionReason || null,
            severity: input.severity || 'INFO',
            detectedAt: sql`now()`,
          })
          .returning();
      },
      input as unknown as Record<string, unknown>
    );

    // Invalidate unresolved conflicts cache
    await this.deleteCache([
      `conflicts:unresolved:all`,
      `conflicts:ipo:${input.ipoId}:unresolved`,
    ]);

    return result[0];
  }

  /**
   * Log a conflict, refreshing the existing UNRESOLVED row for the same
   * (ipoId, tableName, fieldName) instead of inserting a new one every cycle
   * (T-286, P2-3: unbounded re-insert-per-cycle growth in data_conflicts).
   * Only one open conflict per field makes sense at a time -- a fresh
   * disagreement on the same field supersedes the prior unresolved record
   * rather than piling up beside it.
   */
  async upsertConflict(
    input: LogConflictInput
  ): Promise<DataConflictRecord | SameSourceSkipResult> {
    const refusedField = refusedFieldReason(input);
    if (refusedField) {
      logger.warn(
        { ipoId: input.ipoId, tableName: input.tableName, fieldName: input.fieldName, reason: refusedField },
        'data_conflicts: refused row for a bookkeeping or unnamed field (#818)'
      );
      return { skipped: true, reason: refusedField };
    }

    if (isRefusedSameSource(input)) {
      logger.warn(
        { ipoId: input.ipoId, fieldName: input.fieldName, source: input.source1 },
        'data_conflicts: refused same-source row (W-79)'
      );
      return { skipped: true, reason: 'same_source' };
    }

    const upsertRowKey = input.rowKey ?? '';

    const existing = await this.db
      .select({
        id: dataConflicts.id,
        source1: dataConflicts.source1,
        source2: dataConflicts.source2,
        resolutionReason: dataConflicts.resolutionReason,
        documentId: dataConflicts.documentId,
      })
      .from(dataConflicts)
      .where(
        and(
          eq(dataConflicts.ipoId, input.ipoId),
          eq(dataConflicts.tableName, input.tableName),
          eq(dataConflicts.rowKey, upsertRowKey),
          eq(dataConflicts.fieldName, input.fieldName),
          isNull(dataConflicts.resolvedAt),
          // OD-90: a corrigendum suggestion shares this table but is never a source-vs-source
          // conflict — refreshing it would overwrite the admin's proposed value and quote.
          isNull(dataConflicts.documentId),
          // OD-142 (PR #1327 round 1, found by the OD-144 real-walk proof): a "source no longer
          // first" queue item is not a conflict either. Refreshing it turned the item into a
          // HELD_DISPUTED_HIGH_VALUE_LIVE dispute (the item vanished from the queue and the owner
          // would be paged); a real dispute on the same field gets its own row beside the item.
          sql`${dataConflicts.resolutionReason} IS DISTINCT FROM ${SOURCE_NO_LONGER_FIRST}`
        )
      )
      .limit(1);

    if (existing.length === 0) {
      return this.logConflict(input);
    }

    // OD-75: a self-change never overwrites an open CROSS-source dispute on the same field — that
    // dispute is the more important record and must keep feeding the disagreement monitor.
    if (input.source1 === input.source2 && existing[0].source1 !== existing[0].source2) {
      return { skipped: true, reason: 'same_source' };
    }

    // #968 final review (MAJOR): an admin-only record (OD-75 shape, e.g. OVERRIDE_SOURCE_LOST_TO_PRIORITY)
    // never refreshes an open BEHAVIOUR conflict on the same field -- that would turn a live dispute or a
    // HELD_DISPUTED_HIGH_VALUE_LIVE hold into an INFO admin record nothing can release. The admin-only
    // record is skipped (logged); the open dispute already shows the field is contested.
    if (isAdminOnlyConflict({ resolutionReason: input.resolutionReason ?? null }) && isBehaviourConflict(existing[0])) {
      logger.warn(
        { ipoId: input.ipoId, fieldName: input.fieldName, reason: input.resolutionReason, openConflictId: existing[0].id },
        'data_conflicts: admin-only record skipped, a behaviour conflict is open on this field'
      );
      return { skipped: true, reason: 'behaviour_conflict_open' };
    }

    const result = await this.executeQuery(
      'refreshDataConflict',
      async () => {
        return await this.db
          .update(dataConflicts)
          .set({
            source1: input.source1,
            value1: input.value1 || null,
            source2: input.source2,
            value2: input.value2 || null,
            resolvedSource: input.resolvedSource || null,
            resolutionReason: input.resolutionReason || null,
            severity: input.severity || 'INFO',
            rowKey: upsertRowKey,
            detectedAt: sql`now()`,
          })
          .where(eq(dataConflicts.id, existing[0].id))
          .returning();
      },
      input as unknown as Record<string, unknown>
    );

    await this.deleteCache([
      `conflicts:unresolved:all`,
      `conflicts:ipo:${input.ipoId}:unresolved`,
    ]);

    return result[0];
  }

  /**
   * Auto-resolve the open conflict for (ipoId, tableName, fieldName), if any,
   * because a later consolidation cycle found the sources now agree (T-286).
   * Distinguished from manual `resolveConflict` by `resolvedBy: 'SYSTEM'` and
   * `resolutionReason: 'AUTO_RESOLVED_VALUES_CONVERGED'` so the audit trail
   * still shows how the conflict closed. A no-op (returns 0) when there was
   * no open conflict for the field -- the common case.
   */
  // Overloaded: the pre-row-key call shape (ipoId, tableName, fieldName) keeps compiling
  // for the one caller not yet updated (data-consolidation-service.ts, slice s4's job) --
  // rowKey defaults to '' in that shape. The 4-arg shape is the row-key-aware one new
  // callers (item 1 slice s4+) use.
  async autoResolveConverged(
    ipoId: string,
    tableName: string,
    fieldName: string
  ): Promise<number>;
  async autoResolveConverged(
    ipoId: string,
    tableName: string,
    rowKey: string,
    fieldName: string,
    agreeingSource?: ScraperSource
  ): Promise<number>;
  async autoResolveConverged(
    ipoId: string,
    tableName: string,
    rowKeyOrFieldName: string,
    maybeFieldName?: string,
    agreeingSource?: ScraperSource
  ): Promise<number> {
    const rowKey = maybeFieldName !== undefined ? rowKeyOrFieldName : '';
    const fieldName = maybeFieldName !== undefined ? maybeFieldName : rowKeyOrFieldName;

    const result = await this.executeQuery(
      'autoResolveConvergedConflict',
      async () => {
        return await this.db
          .update(dataConflicts)
          .set({
            resolutionReason: 'AUTO_RESOLVED_VALUES_CONVERGED',
            resolvedBy: 'SYSTEM',
            resolvedAt: sql`now()`,
          })
          .where(
            and(
              eq(dataConflicts.ipoId, ipoId),
              eq(dataConflicts.tableName, tableName),
              eq(dataConflicts.rowKey, rowKey),
              eq(dataConflicts.fieldName, fieldName),
              isNull(dataConflicts.resolvedAt),
              // OD-90: only the admin closes a corrigendum suggestion (accept or dismiss).
              isNull(dataConflicts.documentId),
              // OD-142: the queue item clears only by its own rules (rank 1 answered, superseded,
              // admin save); two sources converging is not one of them and must not erase its marker.
              sql`${dataConflicts.resolutionReason} IS DISTINCT FROM ${SOURCE_NO_LONGER_FIRST}`,
              // Requirement 1.5: a third source repeating the shown date does not answer the differing one.
              sql`${dataConflicts.resolutionReason} IS DISTINCT FROM ${DATE_DIFFERS_SOURCE_ORDER}`,
              // Requirement 6.10: with `agreeingSource`, only the row whose losing side this source is.
              // The shown source repeating its own value has not agreed with anyone, unless the row is
              // that source against its own earlier date: stating the shown date again answers it.
              agreeingSource
                ? sql`(${dataConflicts.source1} = ${agreeingSource} OR ${dataConflicts.source2} = ${agreeingSource}) AND (${dataConflicts.resolvedSource} IS DISTINCT FROM ${agreeingSource} OR ${dataConflicts.source1} = ${dataConflicts.source2})`
                : undefined
            )
          )
          .returning({ id: dataConflicts.id });
      },
      { ipoId, tableName, rowKey, fieldName }
    );

    if (result.length > 0) {
      await this.deleteCachePattern(`conflicts:*`);
    }

    return result.length;
  }

  /**
   * Prune RESOLVED conflicts older than `retentionDays` (default 30, mirrors
   * `scraper_logs` retention -- see `non-fatal-side-effects.md` /
   * `SCRAPER_LOG_RETENTION_DAYS`). Never deletes an unresolved row -- an
   * unresolved conflict has no natural expiry until it's resolved.
   */
  async pruneResolved(retentionDays: number = 30): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    const result = await this.executeQuery(
      'pruneResolvedConflicts',
      async () => {
        return await this.db
          .delete(dataConflicts)
          .where(
            and(
              isNotNull(dataConflicts.resolvedAt),
              lt(dataConflicts.resolvedAt, cutoff)
            )
          )
          .returning({ id: dataConflicts.id });
      },
      { retentionDays }
    );

    if (result.length > 0) {
      await this.deleteCachePattern(`conflicts:*`);
    }

    return result.length;
  }

  /**
   * Get all unresolved conflicts (for admin dashboard)
   */
  async findUnresolved(limit?: number): Promise<DataConflictRecord[]> {
    const cacheKey = `conflicts:unresolved:all${limit ? `:limit:${limit}` : ''}`;

    return this.getFromCache(
      cacheKey,
      async () => {
        let query = this.db
          .select()
          .from(dataConflicts)
          .where(isNull(dataConflicts.resolvedAt))
          // #358: detectedAt ties reshuffled which conflicts a `limit` cut off; id breaks the tie.
          .orderBy(desc(dataConflicts.detectedAt), desc(dataConflicts.id));

        if (limit) {
          query = query.limit(limit) as typeof query;
        }

        const results = await query;
        return results;
      },
      300 // 5 minutes TTL (shorter for conflict dashboard)
    );
  }

  /**
   * Get unresolved conflicts for a specific IPO
   */
  async findUnresolvedForIPO(ipoId: string): Promise<DataConflictRecord[]> {
    const cacheKey = `conflicts:ipo:${ipoId}:unresolved`;

    return this.getFromCache(
      cacheKey,
      async () => {
        const results = await this.db
          .select()
          .from(dataConflicts)
          .where(
            and(
              eq(dataConflicts.ipoId, ipoId),
              isNull(dataConflicts.resolvedAt)
            )
          )
          .orderBy(desc(dataConflicts.detectedAt));

        return results;
      },
      300 // 5 minutes TTL
    );
  }

  /**
   * Get all conflicts for an IPO (resolved and unresolved)
   */
  async findByIPOId(ipoId: string): Promise<DataConflictRecord[]> {
    const cacheKey = `conflicts:ipo:${ipoId}:all`;

    return this.getFromCache(
      cacheKey,
      async () => {
        const results = await this.db
          .select()
          .from(dataConflicts)
          .where(eq(dataConflicts.ipoId, ipoId))
          .orderBy(desc(dataConflicts.detectedAt));

        return results;
      },
      1800 // 30 minutes TTL
    );
  }

  /**
   * Get conflicts by severity
   */
  async findBySeverity(
    severity: 'INFO' | 'WARNING' | 'CRITICAL',
    onlyUnresolved: boolean = true
  ): Promise<DataConflictRecord[]> {
    const cacheKey = `conflicts:severity:${severity}:${onlyUnresolved ? 'unresolved' : 'all'}`;

    return this.getFromCache(
      cacheKey,
      async () => {
        const conditions = [eq(dataConflicts.severity, severity)];

        if (onlyUnresolved) {
          conditions.push(isNull(dataConflicts.resolvedAt));
        }

        const results = await this.db
          .select()
          .from(dataConflicts)
          .where(and(...conditions))
          .orderBy(desc(dataConflicts.detectedAt));

        return results;
      },
      300 // 5 minutes TTL
    );
  }

  /**
   * Get conflicts for a specific field across all IPOs
   */
  async findByField(
    tableName: string,
    fieldName: string,
    onlyUnresolved: boolean = true
  ): Promise<DataConflictRecord[]> {
    const cacheKey = `conflicts:field:${tableName}:${fieldName}:${onlyUnresolved ? 'unresolved' : 'all'}`;

    return this.getFromCache(
      cacheKey,
      async () => {
        const conditions = [
          eq(dataConflicts.tableName, tableName),
          eq(dataConflicts.fieldName, fieldName),
        ];

        if (onlyUnresolved) {
          conditions.push(isNull(dataConflicts.resolvedAt));
        }

        const results = await this.db
          .select()
          .from(dataConflicts)
          .where(and(...conditions))
          .orderBy(desc(dataConflicts.detectedAt));

        return results;
      },
      600 // 10 minutes TTL
    );
  }

  /**
   * Resolve a conflict
   */
  async resolveConflict(
    conflictId: string,
    resolution: ResolveConflictInput
  ): Promise<DataConflictRecord | null> {
    const result = await this.executeQuery(
      'resolveConflict',
      async () => {
        return await this.db
          .update(dataConflicts)
          .set({
            resolvedSource: resolution.resolvedSource,
            resolutionReason: resolution.resolutionReason,
            resolvedBy: resolution.resolvedBy,
            resolvedAt: sql`now()`,
            adminNote: resolution.adminNote || null,
          })
          .where(eq(dataConflicts.id, conflictId))
          .returning();
      },
      { conflictId, resolution }
    );

    if (result.length > 0) {
      // Invalidate all conflict caches
      await this.deleteCachePattern(`conflicts:*`);
      return result[0];
    }

    return null;
  }

  /**
   * Bulk resolve conflicts for an IPO
   * Useful for "accept all from source X" operations
   */
  async bulkResolveForIPO(
    ipoId: string,
    resolvedSource: ScraperSource,
    resolvedBy: string,
    resolutionReason: string
  ): Promise<number> {
    const result = await this.executeQuery(
      'bulkResolveConflicts',
      async () => {
        return await this.db
          .update(dataConflicts)
          .set({
            resolvedSource,
            resolutionReason,
            resolvedBy,
            resolvedAt: sql`now()`,
          })
          .where(
            and(
              eq(dataConflicts.ipoId, ipoId),
              isNull(dataConflicts.resolvedAt),
              // OD-90: only the admin closes a corrigendum suggestion (accept or dismiss).
              isNull(dataConflicts.documentId)
            )
          )
          .returning();
      },
      { ipoId, resolvedSource, resolvedBy, resolutionReason }
    );

    // Invalidate all conflict caches
    await this.deleteCachePattern(`conflicts:*`);

    return result.length;
  }

  /**
   * Get conflict statistics
   * Useful for conflict dashboard metrics
   */
  async getConflictStats(ipoId?: string): Promise<ConflictStats> {
    const cacheKey = ipoId ? `conflicts:stats:${ipoId}` : `conflicts:stats:global`;

    return this.getFromCache(
      cacheKey,
      async () => {
        const conditions = ipoId ? [eq(dataConflicts.ipoId, ipoId)] : [];

        // OD-75 review round 2 (PR #914): admin-only rows (a source changing its own value) are
        // shown on the admin list but are not disputes, so they never enter a conflict count.
        const allConflicts = (
          await this.db
            .select()
            .from(dataConflicts)
            .where(conditions.length > 0 ? and(...conditions) : undefined)
        ).filter((c) => isBehaviourConflict(c)); // OD-90: suggestions are not disputes either

        const total = allConflicts.length;
        const unresolved = allConflicts.filter((c) => !c.resolvedAt).length;
        const resolved = allConflicts.filter((c) => c.resolvedAt).length;

        // Count by source (which sources cause most conflicts)
        const bySource: Record<string, number> = {};
        allConflicts.forEach((c) => {
          bySource[c.source1] = (bySource[c.source1] || 0) + 1;
          bySource[c.source2] = (bySource[c.source2] || 0) + 1;
        });

        // Count by severity
        const bySeverity: Record<string, number> = {};
        allConflicts.forEach((c) => {
          bySeverity[c.severity] = (bySeverity[c.severity] || 0) + 1;
        });

        return {
          total,
          unresolved,
          resolved,
          bySource,
          bySeverity,
        };
      },
      300 // 5 minutes TTL
    );
  }

  /**
   * Get conflict rate (conflicts / total updates)
   * Requires cross-referencing with field_sources table
   */
  async getConflictRate(ipoId: string): Promise<number> {
    const conflicts = await this.findByIPOId(ipoId);
    // Note: Accurate rate calculation requires field_sources count
    // For now, return count. Enhance with join query later.
    return conflicts.length;
  }

  /**
   * Delete a conflict record
   * Use with caution - removes audit trail
   */
  async delete(conflictId: string): Promise<boolean> {
    const result = await this.executeQuery(
      'deleteConflict',
      async () => {
        return await this.db
          .delete(dataConflicts)
          .where(eq(dataConflicts.id, conflictId))
          .returning();
      },
      { conflictId }
    );

    if (result.length > 0) {
      await this.deleteCachePattern(`conflicts:*`);
      return true;
    }

    return false;
  }

  /**
   * Delete all conflicts for an IPO
   * Use with caution - removes complete conflict history
   */
  async deleteAllForIPO(ipoId: string): Promise<number> {
    const result = await this.executeQuery(
      'deleteAllConflictsForIPO',
      async () => {
        return await this.db
          .delete(dataConflicts)
          .where(eq(dataConflicts.ipoId, ipoId))
          .returning();
      },
      { ipoId }
    );

    await this.deleteCachePattern(`conflicts:*`);

    return result.length;
  }

  /**
   * Count unresolved conflicts
   * Useful for dashboard badge
   */
  async countUnresolved(ipoId?: string): Promise<number> {
    const conflicts = ipoId
      ? await this.findUnresolvedForIPO(ipoId)
      : await this.findUnresolved();

    return conflicts.length;
  }

  /**
   * Get most problematic fields (fields with most conflicts)
   * Useful for identifying data quality issues
   */
  async getMostProblematicFields(limit: number = 10): Promise<Array<{
    tableName: string;
    fieldName: string;
    conflictCount: number;
  }>> {
    const cacheKey = `conflicts:problematic-fields:limit:${limit}`;

    return this.getFromCache(
      cacheKey,
      async () => {
        const result = await this.db
          .select({
            tableName: dataConflicts.tableName,
            fieldName: dataConflicts.fieldName,
            conflictCount: sql<number>`COUNT(*)::int`,
          })
          .from(dataConflicts)
          .where(isNull(dataConflicts.resolvedAt))
          .groupBy(dataConflicts.tableName, dataConflicts.fieldName)
          .orderBy(desc(sql`COUNT(*)`))
          .limit(limit);

        return result;
      },
      600 // 10 minutes TTL
    );
  }
}
