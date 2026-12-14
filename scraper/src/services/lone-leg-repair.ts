/**
 * Repair of a stored fresh or OFS leg that is larger than the whole issue (A16 PR 2, F-51, OD-97(b)).
 *
 * The live path already refuses such a leg (reconcileFreshAndOfs, loneLegTooLargeReason, both through
 * `legExceedsWholeIssue`). Rows written before that rule keep the impossible value. This repair finds them with the
 * SAME predicate and, per row in one transaction that first takes the field-hold locks every writer takes, clears the
 * offending leg only, retires its provenance, records the cleared value in field_extraction_failures and reopens the
 * plan row so the next source is asked. An admin-held, hidden, scraper-locked row or an ADMIN-sourced leg is kept and
 * named. Rows with no issue size (null or 0) have no base and are never touched.
 */
import { sql } from 'drizzle-orm';
import { lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import { FRESH_OFS_TOLERANCE, legExceedsWholeIssue } from './fresh-ofs-arithmetic.js';
import type { RereadExecutor } from './reread-answer-clear.js';

export const LONE_LEG_RULE_ID = 'FAILED_VALIDATION';

const LEGS = [
  { column: 'freshIssue', sqlColumn: 'fresh_issue' },
  { column: 'ofsIssue', sqlColumn: 'ofs_issue' },
] as const;

export interface LoneLegCandidate {
  ipoId: string;
  slug: string;
  status: string;
  issueSize: number;
  freshIssue: number | null;
  ofsIssue: number | null;
  /** issue_size provenance source, printed so a wrong-low issue size is seen before the leg is cleared. */
  issueSizeSource: string | null;
}

export interface LoneLegRepairResult {
  slug: string;
  cleared: string[];
  held: string[];
  alreadyEmpty: string[];
  reopenedPlanRows: number;
}

/** Statuses a bulk run may act on. Before allotment the issue size and a leg can be stated at different price-band ends (gap above 0.5%), so UPCOMING and OPEN rows are cleared only by naming the slug. */
export const BULK_REPAIR_STATUSES: readonly string[] = ['CLOSED', 'LISTED'];

/** Issue size sources a bulk run (--all) may act on; any other source (or none) needs the slug named after the dry run is read. */
export const TRUSTED_ISSUE_SIZE_SOURCES: readonly string[] = ['NSE', 'BSE', 'DRHP', 'ADMIN'];

/** Pure: which legs of a row break the rule. Same predicate as the live gate. */
export function offendingLegs(row: Pick<LoneLegCandidate, 'issueSize' | 'freshIssue' | 'ofsIssue'>): Array<'freshIssue' | 'ofsIssue'> {
  const out: Array<'freshIssue' | 'ofsIssue'> = [];
  if (row.freshIssue !== null && legExceedsWholeIssue(row.freshIssue, row.issueSize)) out.push('freshIssue');
  if (row.ofsIssue !== null && legExceedsWholeIssue(row.ofsIssue, row.issueSize)) out.push('ofsIssue');
  return out;
}

const rowsOf = (r: unknown): Array<Record<string, unknown>> => ((r as { rows?: Array<Record<string, unknown>> }).rows ?? []);
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Every row, any status (the nightly check reads every status), with an issue size and at least one leg larger than it. */
export async function findLoneLegRows(db: RereadExecutor): Promise<LoneLegCandidate[]> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT i.id, i.slug, i.status::text AS status, i.issue_size::numeric AS issue_size,
             d.fresh_issue::numeric AS fresh_issue, d.ofs_issue::numeric AS ofs_issue,
             (SELECT fs.source FROM field_sources fs WHERE fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.row_key = '' AND fs.field_name = 'issueSize' LIMIT 1) AS issue_size_source
        FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id
       WHERE i.issue_size IS NOT NULL AND i.issue_size > 0
         AND (d.fresh_issue > i.issue_size * ${1 + FRESH_OFS_TOLERANCE} OR d.ofs_issue > i.issue_size * ${1 + FRESH_OFS_TOLERANCE})
       ORDER BY i.slug`)
  );
  return rows
    .map((r) => ({
      ipoId: String(r.id), slug: String(r.slug), status: String(r.status), issueSize: Number(r.issue_size),
      freshIssue: num(r.fresh_issue), ofsIssue: num(r.ofs_issue), issueSizeSource: r.issue_size_source === null ? null : String(r.issue_size_source),
    }))
    .filter((c) => offendingLegs(c).length > 0);
}

/** Repair one row. `apply: false` reads the same rows and writes nothing. */
export async function repairLoneLeg(db: RereadExecutor, row: LoneLegCandidate, options: { apply: boolean }): Promise<LoneLegRepairResult> {
  const result: LoneLegRepairResult = { slug: row.slug, cleared: [], held: [], alreadyEmpty: [], reopenedPlanRows: 0 };
  const cause =
    `A16: stored leg is larger than the whole issue (issue size ${row.issueSize} x 1.005); the value is cleared and the next source is asked. ` +
    `Same rule as the live gate (legExceedsWholeIssue).`;
  await db.transaction(async (tx) => {
    const ipoHold = (await lockAndReadFieldHolds(tx, [row.ipoId], 'ipos')).get(row.ipoId);
    const detailHold = (await lockAndReadFieldHolds(tx, [row.ipoId], protectionTableName('ipo_details', ''))).get(row.ipoId);
    if (!ipoHold || !detailHold) return;
    // Re-read under the lock: the values may have changed since the dry-run listing.
    const cur = rowsOf(
      await tx.execute(sql`
        SELECT i.issue_size::numeric AS issue_size, d.fresh_issue::numeric AS fresh_issue, d.ofs_issue::numeric AS ofs_issue
          FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id WHERE i.id = ${row.ipoId}::uuid`)
    )[0];
    if (!cur) return;
    const live = { issueSize: Number(cur.issue_size), freshIssue: num(cur.fresh_issue), ofsIssue: num(cur.ofs_issue) };
    for (const leg of LEGS) {
      const id = `ipo_details.${leg.column}`;
      const value = live[leg.column];
      if (value === null) { result.alreadyEmpty.push(id); continue; }
      if (!legExceedsWholeIssue(value, live.issueSize)) continue;
      const source = rowsOf(
        await tx.execute(sql`SELECT source FROM field_sources WHERE ipo_id = ${row.ipoId}::uuid AND table_name = 'ipo_details' AND row_key = '' AND field_name = ${leg.column}`)
      )[0]?.source;
      if (detailHold.hidden || detailHold.protectedFields.has(leg.column) || ipoHold.hidden || ipoHold.writeBlocked || source === 'ADMIN') {
        result.held.push(id);
        continue;
      }
      result.cleared.push(id);
      if (!options.apply) continue;
      await tx.execute(sql`UPDATE ipo_details SET ${sql.identifier(leg.sqlColumn)} = NULL, updated_at = now() WHERE ipo_id = ${row.ipoId}::uuid`);
      await tx.execute(sql`
        INSERT INTO field_extraction_failures (ipo_id, table_name, field_name, row_key, rule_id, rank_attempted, extracted_value, cause)
        VALUES (${row.ipoId}::uuid, 'ipo_details', ${leg.column}, '', ${LONE_LEG_RULE_ID}, ${String(source ?? 'DRHP')}, ${String(value)}, ${cause})`);
      await tx.execute(sql`
        WITH gone AS (
          DELETE FROM field_sources WHERE ipo_id = ${row.ipoId}::uuid AND table_name = 'ipo_details' AND row_key = '' AND field_name = ${leg.column}
          RETURNING *)
        INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
        SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${cause} FROM gone g`);
      const reopened = await tx.execute(sql`
        UPDATE ipo_field_plan SET state = 'PENDING', next_due_at = now(), reason_code = NULL, cause = ${cause}, updated_at = now()
         WHERE ipo_id = ${row.ipoId}::uuid AND table_name = 'ipo_details' AND row_key = '' AND field_name = ${leg.sqlColumn} AND state <> 'PENDING'
        RETURNING id`);
      result.reopenedPlanRows += reopened.rows.length;
    }
  });
  return result;
}
