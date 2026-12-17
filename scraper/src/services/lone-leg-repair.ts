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
import { chittorgarhPageId } from '@ipodhan/shared/repositories';
import { lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import { FRESH_OFS_TOLERANCE, legExceedsWholeIssue } from './fresh-ofs-arithmetic.js';
import { clearIpoDetailsColumn } from './ipo-details-clear.js';
import type { RereadExecutor } from './reread-answer-clear.js';

export const LONE_LEG_RULE_ID = 'FAILED_VALIDATION';

const LEGS = [
  { column: 'freshIssue', sqlColumn: 'fresh_issue' },
  { column: 'ofsIssue', sqlColumn: 'ofs_issue' },
] as const;

/** Which stored shape a candidate has: a leg above the whole issue (impossible, A16) or a lone leg below it that no current rule can have written (A11b). */
export type LoneLegClass = 'above_total' | 'below_total';

export type LegColumn = 'freshIssue' | 'ofsIssue';

/** Provenance of one stored leg, as the finder reads it. `unmarked` = no OCR mark at all (`data_lineage->'ocr' IS NULL`, a row written before OD-97), not TEXT or MIXED. */
export interface LegProvenance {
  updatedBy: string | null;
  source: string | null;
  unmarked: boolean;
}

export interface LoneLegCandidate {
  ipoId: string;
  slug: string;
  status: string;
  issueSize: number;
  freshIssue: number | null;
  ofsIssue: number | null;
  /** issue_size provenance source, printed so a wrong-low issue size is seen before the leg is cleared. */
  issueSizeSource: string | null;
  /** Chittorgarh page id from the stored verifier link, used only to print the report 82 split in the dry run. */
  pageId?: string | null;
  freshProvenance?: LegProvenance | null;
  ofsProvenance?: LegProvenance | null;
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

/** Writers whose value is never cleared as an unmarked document read: an exchange or an admin stated it. */
const NOT_A_DOCUMENT_READ_SOURCES: readonly string[] = ['NSE', 'BSE', 'ADMIN'];
const FILING_WRITER = 'FILING_PERSISTER';

/**
 * A11b: the one stored leg of a row whose other leg is empty and which is more than 0.5% BELOW the whole issue, written by
 * the filing persister from a document with no OCR mark at all (a retired writer: OD-97 marks every current write), whose
 * source is not an exchange or an admin. A TEXT- or MIXED-marked leg is a current read and is NOT a candidate here.
 * Returns the leg or null. Pure.
 */
export function belowTotalLeg(row: Pick<LoneLegCandidate, 'issueSize' | 'freshIssue' | 'ofsIssue' | 'freshProvenance' | 'ofsProvenance'>): LegColumn | null {
  if (!(row.issueSize > 0)) return null;
  const hasFresh = row.freshIssue !== null;
  const hasOfs = row.ofsIssue !== null;
  if (hasFresh === hasOfs) return null;
  const column: LegColumn = hasFresh ? 'freshIssue' : 'ofsIssue';
  const value = (hasFresh ? row.freshIssue : row.ofsIssue) as number;
  const prov = hasFresh ? row.freshProvenance : row.ofsProvenance;
  if (!(value < row.issueSize * (1 - FRESH_OFS_TOLERANCE))) return null;
  if (!prov || prov.updatedBy !== FILING_WRITER || !prov.unmarked) return null;
  if (prov.source === null || NOT_A_DOCUMENT_READ_SOURCES.includes(prov.source)) return null;
  return column;
}

export function classOf(row: Parameters<typeof belowTotalLeg>[0]): LoneLegClass | null {
  if (offendingLegs(row).length > 0) return 'above_total';
  return belowTotalLeg(row) ? 'below_total' : null;
}

export type Report82Verdict = 'agrees' | 'disagrees' | 'not_listed';

/** Pure: does report 82's own split for this row's page id state the stored lone leg? 0.5% of the report total, as fillFreshOfsIfNull. */
export function report82Verdict(
  row: Pick<LoneLegCandidate, 'pageId' | 'freshIssue' | 'ofsIssue'>,
  leg: LegColumn,
  report: ReadonlyArray<{ pageId: string | null; freshIssue: string; ofsIssue: string }>
): Report82Verdict {
  const listed = row.pageId ? report.find((r) => r.pageId === row.pageId) : undefined;
  if (!listed) return 'not_listed';
  const stored = leg === 'freshIssue' ? row.freshIssue : row.ofsIssue;
  const reported = Number(leg === 'freshIssue' ? listed.freshIssue : listed.ofsIssue);
  const tol = FRESH_OFS_TOLERANCE * (Number(listed.freshIssue) + Number(listed.ofsIssue));
  return stored !== null && Math.abs(stored - reported) <= tol ? 'agrees' : 'disagrees';
}

const rowsOf = (r: unknown): Array<Record<string, unknown>> => ((r as { rows?: Array<Record<string, unknown>> }).rows ?? []);
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** SQL fragment for the provenance of one leg: who wrote it, from which source, and whether it carries any OCR mark. */
const legProvenance = (field: string) => sql`(SELECT jsonb_build_object('updatedBy', fs.updated_by, 'source', fs.source::text, 'unmarked', (fs.data_lineage->'ocr') IS NULL)
  FROM field_sources fs WHERE fs.ipo_id = i.id AND fs.table_name = 'ipo_details' AND fs.row_key = '' AND fs.field_name = ${field} LIMIT 1)`;

const parseProvenance = (v: unknown): LegProvenance | null => {
  const o = typeof v === 'string' ? (JSON.parse(v) as Record<string, unknown>) : (v as Record<string, unknown> | null);
  if (!o) return null;
  return { updatedBy: o.updatedBy == null ? null : String(o.updatedBy), source: o.source == null ? null : String(o.source), unmarked: o.unmarked === true };
};

/**
 * Every row, any status (the nightly check reads every status), in either class: with an issue size and a leg larger
 * than it (above_total), or with exactly one stored leg below it and an unmarked filing-persister provenance (below_total).
 */
export async function findLoneLegRows(db: RereadExecutor): Promise<Array<LoneLegCandidate & { legClass: LoneLegClass }>> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT i.id, i.slug, i.status::text AS status, i.issue_size::numeric AS issue_size, i.verifier_url AS verifier_url,
             d.fresh_issue::numeric AS fresh_issue, d.ofs_issue::numeric AS ofs_issue,
             (SELECT fs.source FROM field_sources fs WHERE fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.row_key = '' AND fs.field_name = 'issueSize' LIMIT 1) AS issue_size_source,
             ${legProvenance('freshIssue')} AS fresh_prov, ${legProvenance('ofsIssue')} AS ofs_prov
        FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id
       WHERE i.issue_size IS NOT NULL AND i.issue_size > 0
         AND (d.fresh_issue > i.issue_size * ${1 + FRESH_OFS_TOLERANCE} OR d.ofs_issue > i.issue_size * ${1 + FRESH_OFS_TOLERANCE}
              OR (d.fresh_issue IS NOT NULL AND d.ofs_issue IS NULL AND d.fresh_issue < i.issue_size * ${1 - FRESH_OFS_TOLERANCE})
              OR (d.ofs_issue IS NOT NULL AND d.fresh_issue IS NULL AND d.ofs_issue < i.issue_size * ${1 - FRESH_OFS_TOLERANCE}))
       ORDER BY i.slug`)
  );
  const out: Array<LoneLegCandidate & { legClass: LoneLegClass }> = [];
  for (const r of rows) {
    const c: LoneLegCandidate = {
      ipoId: String(r.id), slug: String(r.slug), status: String(r.status), issueSize: Number(r.issue_size),
      freshIssue: num(r.fresh_issue), ofsIssue: num(r.ofs_issue), issueSizeSource: r.issue_size_source === null ? null : String(r.issue_size_source),
      pageId: chittorgarhPageId(r.verifier_url == null ? undefined : String(r.verifier_url)) ?? null,
      freshProvenance: parseProvenance(r.fresh_prov), ofsProvenance: parseProvenance(r.ofs_prov),
    };
    const legClass = classOf(c);
    if (legClass) out.push({ ...c, legClass });
  }
  return out;
}

/** Repair one row. `apply: false` reads the same rows and writes nothing. */
export async function repairLoneLeg(
  db: RereadExecutor,
  row: LoneLegCandidate,
  options: { apply: boolean; /** below_total legs are cleared only when the slug was named after the dry run was read. */ includeBelowTotal?: boolean }
): Promise<LoneLegRepairResult> {
  const result: LoneLegRepairResult = { slug: row.slug, cleared: [], held: [], alreadyEmpty: [], reopenedPlanRows: 0 };
  const causeAbove =
    `A16: stored leg is larger than the whole issue (issue size ${row.issueSize} x 1.005); the value is cleared and the next source is asked. ` +
    `Same rule as the live gate (legExceedsWholeIssue).`;
  const causeBelow =
    `A11b: stored lone leg is below the whole issue (issue size ${row.issueSize} x 0.995) and was written by a retired document read with no OCR mark; ` +
    `the value is cleared and the next source is asked (report 82 refills a pair that reconciles).`;
  await db.transaction(async (tx) => {
    const ipoHold = (await lockAndReadFieldHolds(tx, [row.ipoId], 'ipos')).get(row.ipoId);
    const detailHold = (await lockAndReadFieldHolds(tx, [row.ipoId], protectionTableName('ipo_details', ''))).get(row.ipoId);
    if (!ipoHold || !detailHold) return;
    // Re-read under the lock: the values may have changed since the dry-run listing.
    const cur = rowsOf(
      await tx.execute(sql`
        SELECT i.issue_size::numeric AS issue_size, d.fresh_issue::numeric AS fresh_issue, d.ofs_issue::numeric AS ofs_issue,
               ${legProvenance('freshIssue')} AS fresh_prov, ${legProvenance('ofsIssue')} AS ofs_prov
          FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id WHERE i.id = ${row.ipoId}::uuid`)
    )[0];
    if (!cur) return;
    const live = {
      issueSize: Number(cur.issue_size), freshIssue: num(cur.fresh_issue), ofsIssue: num(cur.ofs_issue),
      freshProvenance: parseProvenance(cur.fresh_prov), ofsProvenance: parseProvenance(cur.ofs_prov),
    };
    // The class is decided again under the lock from the live values and provenance, never from the dry-run listing.
    const belowLeg = options.includeBelowTotal ? belowTotalLeg(live) : null;
    for (const leg of LEGS) {
      const id = `ipo_details.${leg.column}`;
      const value = live[leg.column];
      if (value === null) { result.alreadyEmpty.push(id); continue; }
      const isAbove = legExceedsWholeIssue(value, live.issueSize);
      if (!isAbove && belowLeg !== leg.column) continue;
      const cause = isAbove ? causeAbove : causeBelow;
      const source = rowsOf(
        await tx.execute(sql`SELECT source FROM field_sources WHERE ipo_id = ${row.ipoId}::uuid AND table_name = 'ipo_details' AND row_key = '' AND field_name = ${leg.column}`)
      )[0]?.source;
      if (detailHold.hidden || detailHold.protectedFields.has(leg.column) || ipoHold.hidden || ipoHold.writeBlocked || source === 'ADMIN') {
        result.held.push(id);
        continue;
      }
      result.cleared.push(id);
      if (!options.apply) continue;
      await clearIpoDetailsColumn(tx, { ipoId: row.ipoId, column: leg.column, door: 'lone-leg-repair.clear', source: 'repair-lone-leg' });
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
