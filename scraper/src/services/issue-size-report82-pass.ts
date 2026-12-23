/**
 * OD-181 / OD-187, live path: bring the stored issue size of every CLOSED IPO, and every IPO listed under
 * 30 days ago, in line with the total Chittorgarh's own list (report 82) states for the row's page id.
 * The daily closed-row reconcile calls this pass; `scripts/repair-issue-size-from-report82.ts` keeps its
 * own one-time path over the same decision (`issue-size-report82-catch-up.ts`).
 *
 * Who owns the stored value decides (a Chittorgarh figure, or a T-452 repair value, is replaced; an
 * exchange, document, admin or untracked value is kept). The write goes through
 * `IPORepository.applyIssueSizeRepair` (admin hold honoured) and stamps CHITTORGARH provenance with the
 * previous value and source. Unlike the one-time tool, the daily pass may correct again each day inside
 * the window (owner, 2026-12-13); the window closes 30 days after listing.
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type * as schema from '@ipodhan/shared/db/schema';
import * as tables from '@ipodhan/shared/db/schema';
import { FieldSourcesRepository, IPORepository } from '@ipodhan/shared';
import { HeldByAdminError, assertNotHeld } from '@ipodhan/shared/services/field-hold';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import logger from '../utils/logger.js';
import { REPORT82_CONFIDENCE } from './chittorgarh-issue-type-fill.js';
import { requireSkipSlugs } from './unsafe-link-slugs.js';
import { webClaim, CHITTORGARH_REPORT_82_URL } from './write-source-claims.js';
import {
  CATCH_UP_TOOL, REPORT82_TOTAL_COL, T452_REPAIR_NOTE_PREFIX, chittorgarhPageIdOf, collectIssueTotalsByPageId, decideIssueSizeCatchUp,
  type CatchUpVerdict,
} from './issue-size-report82-catch-up.js';

type Db = NodePgDatabase<typeof schema>;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
const NO_CACHE = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async (): Promise<string[]> => [] } as never;

/** A listed IPO stays correctable this many days after its listing date (owner, 2026-12-13). */
export const LISTED_RECORRECT_DAYS = 30;

export interface IssueSizePassRow {
  id: string; slug: string; status: string; issueSize: string | null; verifierUrl: string | null;
  source: string | null; lineage: unknown; protected: boolean;
  [lockFact: string]: unknown;
}
export interface IssueSizePassDeps {
  db: Db;
  redis: Redis | null;
  records: ReadonlyArray<Record<string, unknown>>;
  apply: boolean;
  /** Today in IST, yyyy-mm-dd. */
  today: string;
  caller: string;
  /** Also correct IPOs listed under 30 days ago (flag `ENABLE_LISTED_RECORRECT`); CLOSED rows are always in. */
  includeListed: boolean;
  /** E1674: rows whose stored link failed the link check are not judged or written. Required: a missing set throws. */
  skipSlugs: ReadonlySet<string>;
  onDecision?: (row: IssueSizePassRow, d: { verdict: CatchUpVerdict; reason: string }, reference: unknown) => void;
  onError?: (row: IssueSizePassRow, error: unknown) => void;
}
export interface IssueSizePassResult {
  rows: number; counts: Record<string, number>; written: number; writtenSlugs: string[];
  held: number; changedSinceRead: number; failed: number; failedSlugs: string[];
}

async function loadRows(db: Db, today: string, includeListed: boolean): Promise<IssueSizePassRow[]> {
  return rowsOf<IssueSizePassRow>(
    await db.execute(sql`
      SELECT i.id::text AS id, i.slug, i.status::text AS status, i.issue_size::text AS "issueSize", i.verifier_url AS "verifierUrl",
             fs.source::text AS source, fs.data_lineage AS lineage,
             ${scraperWriteBlockSqlColumns()},
             EXISTS (SELECT 1 FROM field_protection_metadata p
                      WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = 'issueSize' AND p.is_protected) AS protected
        FROM ipos i
        LEFT JOIN field_sources fs
          ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'issueSize' AND fs.row_key = ''
       WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL
         AND (i.status = 'CLOSED' OR (${includeListed}::boolean AND i.status = 'LISTED' AND i.listing_date >= (${today}::date - ${LISTED_RECORRECT_DAYS}::int)))
       ORDER BY i.slug`)
  );
}

export function issueSizeReport82WriteOptions(readAt: string) {
  return { door: 'ipo-repository.update:fill' as const, claim: webClaim('CHITTORGARH', CHITTORGARH_REPORT_82_URL, readAt) };
}

async function applyRow(deps: IssueSizePassDeps, row: IssueSizePassRow, reference: number, pageId: string, readAt: string): Promise<boolean> {
  const changed = await deps.db.transaction(async (tx) => {
    const cur = rowsOf<{ issueSize: string | null }>(await tx.execute(sql`SELECT issue_size::text AS "issueSize" FROM ipos WHERE id = ${row.id} FOR UPDATE`))[0];
    if (!cur || cur.issueSize !== row.issueSize) return false;
    const fsNow = rowsOf<{ source: string | null; lineage: unknown }>(
      await tx.execute(sql`SELECT source::text AS source, data_lineage AS lineage FROM field_sources
        WHERE ipo_id = ${row.id} AND table_name = 'ipos' AND field_name = 'issueSize' AND row_key = '' FOR UPDATE`)
    )[0];
    const again = decideIssueSizeCatchUp({ stored: Number(cur.issueSize), source: fsNow?.source ?? null, lineage: fsNow?.lineage, hasPageId: true, reference, recorrect: true });
    if (again.verdict !== 'WRITE' || (fsNow?.source ?? null) !== row.source) return false;
    assertNotHeld(await new IPORepository(tx, NO_CACHE).applyIssueSizeRepair(row.id, String(reference), undefined, issueSizeReport82WriteOptions(readAt)), row.id);
    // app-clock-ok: readAt is a lineage note, not an ordering timestamp
    const lineage = { tool: CATCH_UP_TOOL, caller: deps.caller, od: 'OD-187', method: 'CHITTORGARH_REPORT_82', field: REPORT82_TOTAL_COL, pageId, readAt, replacedSource: row.source };
    if (row.source === 'ADMIN') {
      // A T-452 repair value is a tool's Chittorgarh figure filed at ADMIN rank; only that exact row is relabelled.
      const relabelled = await tx
        .update(tables.fieldSources)
        .set({ source: 'CHITTORGARH', confidence: REPORT82_CONFIDENCE, previousValue: row.issueSize, previousSource: 'ADMIN', dataLineage: lineage, updatedAt: sql`now()`, updatedBy: deps.caller })
        .where(sql`${tables.fieldSources.ipoId} = ${row.id} AND ${tables.fieldSources.tableName} = 'ipos' AND ${tables.fieldSources.fieldName} = 'issueSize'
          AND ${tables.fieldSources.rowKey} = '' AND ${tables.fieldSources.source} = 'ADMIN'
          AND ${tables.fieldSources.dataLineage}->>'note' LIKE ${T452_REPAIR_NOTE_PREFIX + '%'}
          AND NOT (${tables.fieldSources.dataLineage} ? 'method') AND NOT (${tables.fieldSources.dataLineage} ? 'adminKeys')`)
        .returning({ id: tables.fieldSources.id });
      if (relabelled.length !== 1) throw new Error(`provenance row of ${row.slug} is no longer a T-452 repair row; nothing written`);
    } else {
      const stamped = await new FieldSourcesRepository(tx, NO_CACHE).trackFieldUpdate({
        ipoId: row.id, tableName: 'ipos', fieldName: 'issueSize', source: 'CHITTORGARH', confidence: REPORT82_CONFIDENCE,
        previousValue: row.issueSize, incomingValue: String(reference), dataLineage: lineage, updatedBy: deps.caller,
      });
      if (!stamped) throw new Error(`provenance row of ${row.slug} was not written; nothing written`);
    }
    return true;
  }).catch((e) => {
    if (e instanceof HeldByAdminError) return false;
    throw e;
  });
  if (changed && deps.redis) {
    // Best effort after the commit (non-fatal): a Redis error must not turn a stored write into a failed row.
    await new IPORepository(deps.db, deps.redis).invalidateIpoCache(row.id, row.slug).catch((e) =>
      logger.warn({ slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e) }, 'Issue size pass: cache invalidation failed (non-fatal)')
    );
  }
  return changed;
}

/** The whole pass: decide every in-window row against the list, then (when `apply`) write. */
export async function runIssueSizePass(deps: IssueSizePassDeps): Promise<IssueSizePassResult> {
  const skipSlugs = requireSkipSlugs(deps.skipSlugs, 'issue size pass');
  const totals = collectIssueTotalsByPageId(deps.records);
  if (totals.size === 0) throw new Error('report 82 gave no usable total; refusing to judge any row against an empty list');
  const pageIdCount = new Map<string, number>();
  for (const r of rowsOf<{ verifierUrl: string | null }>(await deps.db.execute(sql`SELECT verifier_url AS "verifierUrl" FROM ipos WHERE verifier_url IS NOT NULL`))) {
    const id = chittorgarhPageIdOf(r.verifierUrl);
    if (id) pageIdCount.set(id, (pageIdCount.get(id) ?? 0) + 1);
  }
  const rows = await loadRows(deps.db, deps.today, deps.includeListed);
  // app-clock-ok: a lineage note of when the list was read, never ordered against a database time
  const readAt = new Date().toISOString();
  const out: IssueSizePassResult = { rows: rows.length, counts: {}, written: 0, writtenSlugs: [], held: 0, changedSinceRead: 0, failed: 0, failedSlugs: [] };
  for (const row of rows) {
    if (skipSlugs.has(row.slug)) { out.counts.SKIPPED_UNSAFE_LINK = (out.counts.SKIPPED_UNSAFE_LINK ?? 0) + 1; continue; }
    const pageId = chittorgarhPageIdOf(row.verifierUrl);
    const reference = pageId ? totals.get(pageId) : undefined;
    const d = decideIssueSizeCatchUp({
      stored: row.issueSize === null ? null : Number(row.issueSize), source: row.source, lineage: row.lineage, hasPageId: !!pageId, reference,
      held: row.protected || scraperWriteBlockedRaw(row as never).blocked, duplicatePageId: !!pageId && (pageIdCount.get(pageId) ?? 0) > 1, recorrect: true,
    });
    out.counts[d.verdict] = (out.counts[d.verdict] ?? 0) + 1;
    deps.onDecision?.(row, d, reference);
    if (d.verdict !== 'WRITE' || typeof reference !== 'number' || !pageId || !deps.apply) continue;
    try {
      if (await applyRow(deps, row, reference, pageId, readAt)) { out.written++; out.writtenSlugs.push(row.slug); } else out.changedSinceRead++;
    } catch (e) {
      out.failed++;
      out.failedSlugs.push(row.slug);
      deps.onError?.(row, e);
    }
  }
  return out;
}
