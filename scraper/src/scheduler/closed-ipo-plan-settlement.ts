/**
 * "Is this IPO's plan settled?" -- read from the DB, in ONE place (review round 4, M-2).
 *
 * The closed-IPO job's DONE rule (OD-79, §6.2) needs two facts about the STORED
 * `ipo_field_plan` rows of an IPO, read after the walk:
 *   - how many rows are stored (M-1: a generator that REPORTS rows proves nothing;
 *     a plan that was never written must not be sealed DONE), and
 *   - how many are not settled.
 *
 * Settled = a terminal state, taken from the ONE exported list
 * (`FIELD_PLAN_TERMINAL_STATES`, ipo-field-plan-repository.ts). The predicate is
 * `state NOT IN (<terminal states>)`, never an IN-list of the open states: a new
 * `field_plan_state` value then counts as UNSETTLED and blocks DONE, instead of
 * silently counting as settled.
 *
 * Imported by the job wiring (scraper/src/index.ts), the integration test and the
 * repair tool (scraper/scripts/repair-closed-ipo-false-done.ts). The detection
 * floor (scripts/audit-detection-floor.mjs) is plain Node and cannot import this
 * TypeScript; a unit test pins its literal list to the same constant.
 */
import { and, eq, sql, type SQL } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { FIELD_PLAN_TERMINAL_STATES } from '@ipodhan/shared/repositories';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { columnToCamelCase } from '../config/field-name-case.js';
import { causeSegments, isUnsettledAnswer } from '../services/field-plan-unsettled.js';
import { loadFieldManifest } from '../config/field-manifest-loader.js';
import {
  columnProvenance,
  makeColumnValuesRead,
  makeStoredDocumentsRead,
  makeStoredValueReader,
  STORED_VALUE_TABLES,
  type StoredValue,
  type StoredValueReader,
} from '../services/field-plan-walk-stored-values.js';

export { FIELD_PLAN_TERMINAL_STATES };

export interface PlanSettlement {
  /** `ipo_field_plan` rows stored for the IPO. */
  stored: number;
  /** Of those, rows whose state is NOT terminal. */
  unsettled: number;
  /** The unsettled rows per state (only non-terminal states appear). */
  unsettledByState: Record<string, number>;
}

/** `<stateColumn>::text NOT IN ('SUPPLIED', 'NOT_PRINTED', 'EXHAUSTED')` as bound parameters. */
export function unsettledPlanStatePredicate(stateColumn: SQL): SQL {
  const terminal = sql.join(
    FIELD_PLAN_TERMINAL_STATES.map((s) => sql`${s}`),
    sql`, `
  );
  return sql`${stateColumn}::text NOT IN (${terminal})`;
}

type ExecDb = { execute: (q: SQL) => Promise<unknown> };

interface SettlementRow {
  state: string;
  unsettled: boolean;
  n: number | string;
}

export function summarisePlanSettlement(rows: SettlementRow[]): PlanSettlement {
  const out: PlanSettlement = { stored: 0, unsettled: 0, unsettledByState: {} };
  for (const r of rows) {
    const n = Number(r.n);
    out.stored += n;
    if (r.unsettled) {
      out.unsettled += n;
      out.unsettledByState[r.state] = (out.unsettledByState[r.state] ?? 0) + n;
    }
  }
  return out;
}

/** Stored + unsettled plan rows of one IPO, per state, in one query. */
export async function readPlanSettlement(db: ExecDb, ipoId: string): Promise<PlanSettlement> {
  const result = await db.execute(sql`
    SELECT p.state::text AS state,
           ${unsettledPlanStatePredicate(sql.raw('p.state'))} AS unsettled,
           count(*)::int AS n
      FROM ipo_field_plan p
     WHERE p.ipo_id = ${ipoId}::uuid
     GROUP BY p.state`);
  const rows = ((result as { rows?: SettlementRow[] }).rows ?? (result as SettlementRow[])) as SettlementRow[];
  return summarisePlanSettlement(rows);
}

/** Every table a closed IPO's plan row can hold a value in. */
export const CLOSED_IPO_HELD_TABLES: readonly string[] = [
  ...STORED_VALUE_TABLES,
  'ipos',
  'ipo_details',
  'ipo_intermediaries',
  'promoters',
];

export interface HeldPlanRow {
  state: string;
  reasonCode: string | null;
  cause: string | null;
  /** The row's ranked sources, rank 1 first. */
  ranks: ReadonlyArray<string | null>;
  /** The per-rank answers of the last pass that stored nothing; null when none were recorded. */
  answers?: ReadonlyArray<{ source: string; outcome: string; cause?: string }> | null;
}

/**
 * Does the stored value close this open row of a CLOSED IPO? Only when the field ranks the source that
 * stored it, and what left the row open cannot change by itself: a structural gap, a lost priority
 * comparison, a writer that returned no result, or a "not yet" from a source ranked BELOW the holder.
 * A timeout, a refused value or a "not yet" from a higher source leaves the row open (OD-311), by the walk's
 * own rule (`field-plan-unsettled.ts`).
 */
export function heldRowClose(row: HeldPlanRow, stored: StoredValue): { source: string; rank: number } | null {
  if (!stored.present || !stored.source) return null;
  const rank = row.ranks.indexOf(stored.source) + 1;
  if (rank === 0) return null;
  const cause = row.cause ?? '';
  // A source at or above the holder that may still answer (a timeout, a refused value) keeps the row open,
  // whether the row's cause or only its recorded answers say so.
  const rankOf = (source: string) => row.ranks.indexOf(source) + 1;
  const atOrAboveHolder = (source: string) => rankOf(source) > 0 && rankOf(source) <= rank;
  const answers = row.answers ?? [];
  const segments = causeSegments(cause);
  if (segments.some((s) => s.unsettled && atOrAboveHolder(s.source))) return null;
  if (answers.some((a) => atOrAboveHolder(a.source) && isUnsettledAnswer(a.outcome, a.cause))) return null;
  // Older structural write refusals dropped the pass's refusals from the cause, so the row closes only
  // when the answers show what the holder and every source above it said.
  const answered = new Set(answers.map((a) => a.source));
  if (cause.includes(':WRITE_REFUSED:') && row.ranks.slice(0, rank).some((s) => s !== null && !answered.has(s))) return null;
  if (row.state === 'CHECK_FAILED') {
    const settledFact =
      cause.startsWith('[gap-key:') || row.reasonCode === 'LOST_TO_HIGHER_PRIORITY' || cause === 'no field result returned';
    return settledFact ? { source: stored.source, rank } : null;
  }
  if (row.state === 'NOT_AVAILABLE_YET') {
    return segments.length > 0 && segments.every((s) => rankOf(s.source) > rank) ? { source: stored.source, rank } : null;
  }
  return null;
}

type HeldDb = Parameters<typeof makeColumnValuesRead>[0] & ExecDb;

/** The stored-value read of the walk (OD-311), over every table a closed IPO's plan names. */
export function makeClosedIpoHeldReader(db: HeldDb): StoredValueReader {
  // Read straight from the table: this job holds no cache, and a walk of the same run has just written.
  const sourcesOf = (ipoId: string, tableName: string) =>
    (db as unknown as NodePgDatabase<typeof schema>)
      .select()
      .from(schema.fieldSources)
      .where(and(eq(schema.fieldSources.ipoId, ipoId), eq(schema.fieldSources.tableName, tableName)));
  return makeStoredValueReader(
    {
      columnValues: makeColumnValuesRead(db),
      provenance: async (ipoId, tableName, camelFieldName) =>
        columnProvenance(await sourcesOf(ipoId, tableName), camelFieldName),
      documents: makeStoredDocumentsRead(db),
      manifestDocumentType: (tableName, fieldName) => loadFieldManifest().fields[`${tableName}.${fieldName}`]?.documentType,
    },
    CLOSED_IPO_HELD_TABLES
  );
}

interface OpenPlanRow {
  id: string;
  ipo_id: string;
  table_name: string;
  field_name: string;
  state: string;
  reason_code: string | null;
  cause: string | null;
  rank1_source: string | null;
  rank2_source: string | null;
  rank3_source: string | null;
  answers: HeldPlanRow['answers'];
}

const rowsOf = <T>(result: unknown): T[] => ((result as { rows?: T[] }).rows ?? (result as T[])) as T[];

export interface HeldCloseSummary {
  /** Plan rows closed because the value is held, per `table.field`. */
  closed: number;
  closedByField: Record<string, number>;
  /** IPOs recorded as completed by this pass. */
  completed: string[];
  /** Rows whose stored value could not be read; they stay open. */
  unreadable: number;
  /** The cause of the first such failure. */
  unreadableCause?: string;
}

/**
 * The closed-IPO job's last step (requirement 1.16): for the IPOs closed in the window, close every open
 * plan row whose value is held, then record the IPOs with nothing left open as completed. No stored value
 * and no `field_sources` record is changed. Without this a row parked under a gap key, or left open by a
 * refused or out-ranked answer, stayed open although the page shows the value.
 */
export async function closeHeldPlanRows(
  db: ExecDb,
  params: { closedSince: string; today: string; now: Date; reader: StoredValueReader }
): Promise<HeldCloseSummary> {
  const summary: HeldCloseSummary = { closed: 0, closedByField: {}, completed: [], unreadable: 0 };
  const inWindow = sql`i.close_date >= ${params.closedSince}::date AND i.close_date < ${params.today}::date
    AND upper(i.status::text) IN ('CLOSED', 'LISTED') AND i.hidden_at IS NULL`;
  const at = sql`(${params.now.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

  const open = rowsOf<OpenPlanRow>(
    await db.execute(sql`
      SELECT p.id, p.ipo_id, p.table_name, p.field_name, p.state::text AS state, p.reason_code, p.cause,
             p.rank1_source, p.rank2_source, p.rank3_source, p.answers
        FROM ipo_field_plan p JOIN ipos i ON i.id = p.ipo_id
       WHERE ${inWindow} AND p.row_key = '' AND p.state IN ('CHECK_FAILED', 'NOT_AVAILABLE_YET')
         AND p.claimed_at IS NULL AND p.reopened_under_policy IS NULL`)
  );

  for (const row of open) {
    let stored: StoredValue;
    try {
      stored = await params.reader(row.ipo_id, row.table_name, columnToCamelCase(row.field_name), row.field_name);
    } catch (error) {
      summary.unreadable += 1;
      const err = error as Error & { cause?: { message?: string; code?: string } };
      summary.unreadableCause ??= [err.message, err.cause?.message, err.cause?.code].filter(Boolean).join(' / ');
      continue;
    }
    const held = heldRowClose(
      { state: row.state, reasonCode: row.reason_code, cause: row.cause, ranks: [row.rank1_source, row.rank2_source, row.rank3_source], answers: row.answers },
      stored
    );
    if (!held) continue;
    // Guarded on what was read: a walker that claimed or re-settled the row since keeps its own result.
    const written = rowsOf<unknown>(
      await db.execute(sql`
        UPDATE ipo_field_plan
           SET state = 'SUPPLIED', next_due_at = NULL, reason_code = NULL, cause = ${`STORED_BY_WRITER:${held.source}`},
               chosen_source = ${held.source}, chosen_rank = ${held.rank}, chosen_document_id = ${stored.documentId ?? null}::uuid,
               chosen_document_type = ${stored.documentType ?? null}, chosen_sha256 = ${stored.sha256 ?? null}, chosen_page = NULL,
               updated_at = ${at}
         WHERE id = ${row.id}::uuid AND state::text = ${row.state} AND claimed_at IS NULL AND cause IS NOT DISTINCT FROM ${row.cause}
        RETURNING id`)
    );
    if (written.length === 0) continue;
    summary.closed += 1;
    const key = `${row.table_name}.${row.field_name}`;
    summary.closedByField[key] = (summary.closedByField[key] ?? 0) + 1;
  }

  const completed = rowsOf<{ ipo_id: string }>(
    await db.execute(sql`
      UPDATE closed_ipo_resourcing r
         SET outcome = 'DONE', cause_class = NULL, cause_detail = NULL, fields_left_empty = 0, updated_at = ${at}
        FROM ipos i
       WHERE i.id = r.ipo_id AND ${inWindow} AND r.outcome <> 'DONE'
         AND EXISTS (SELECT 1 FROM ipo_field_plan p WHERE p.ipo_id = r.ipo_id)
         AND NOT EXISTS (SELECT 1 FROM ipo_field_plan p WHERE p.ipo_id = r.ipo_id AND ${unsettledPlanStatePredicate(sql.raw('p.state'))})
      RETURNING r.ipo_id`)
  );
  summary.completed = completed.map((r) => r.ipo_id);
  return summary;
}
