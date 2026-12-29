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
import { sql, type SQL } from 'drizzle-orm';
import { FIELD_PLAN_TERMINAL_STATES, FieldSourcesRepository } from '@ipodhan/shared/repositories';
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
}

/**
 * Does the stored value close this open row of a CLOSED IPO? Only when the field ranks the source that
 * stored it, and what left the row open cannot change by itself: a structural gap, a lost priority
 * comparison, a writer that returned no result, or a "not yet" from a source ranked BELOW the holder.
 * A timeout, a refused value or a "not yet" from a higher source leaves the row open (OD-311).
 */
export function heldRowClose(row: HeldPlanRow, stored: StoredValue): { source: string; rank: number } | null {
  if (!stored.present || !stored.source) return null;
  const rank = row.ranks.indexOf(stored.source) + 1;
  if (rank === 0) return null;
  const cause = row.cause ?? '';
  if (row.state === 'CHECK_FAILED') {
    const settledFact =
      cause.startsWith('[gap-key:') || row.reasonCode === 'LOST_TO_HIGHER_PRIORITY' || cause === 'no field result returned';
    return settledFact ? { source: stored.source, rank } : null;
  }
  if (row.state === 'NOT_AVAILABLE_YET') {
    const asked = [...cause.matchAll(/rank(\d):/g)].map((m) => Number(m[1]));
    return asked.length > 0 && asked.every((r) => r > rank) ? { source: stored.source, rank } : null;
  }
  return null;
}

type HeldDb = Parameters<typeof makeColumnValuesRead>[0] & ExecDb;

/** The stored-value read of the walk (OD-311), over every table a closed IPO's plan names. */
export function makeClosedIpoHeldReader(db: HeldDb): StoredValueReader {
  const fieldSources = new FieldSourcesRepository(db as never, undefined as never);
  return makeStoredValueReader(
    {
      columnValues: makeColumnValuesRead(db),
      provenance: async (ipoId, tableName, camelFieldName) =>
        columnProvenance(await fieldSources.findByTable(ipoId, tableName), camelFieldName),
      documents: makeStoredDocumentsRead(db),
      manifestDocumentType: (tableName, fieldName) => loadFieldManifest().fields[`${tableName}.${fieldName}`]?.documentType,
    },
    CLOSED_IPO_HELD_TABLES
  );
}
