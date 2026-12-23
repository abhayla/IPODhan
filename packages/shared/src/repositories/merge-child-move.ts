/**
 * OD-266: when two rows are proven one issue (shared CIN or ISIN and the same bid dates), the dropped row's
 * reader-facing child rows MOVE to the survivor instead of holding the merge. Per table:
 *  - no survivor row for the same key: the row moves;
 *  - a survivor row for the same key that agrees: the survivor's blanks are filled and the duplicate is deleted;
 *  - a survivor row for the same key that states something else: a contradiction, the merge is refused.
 * The decision (`planChildMove`) is pure; `applyChildMove` writes inside the merge transaction and returns what
 * `unmergeDuplicate` needs to put every row back.
 */
import { sql } from 'drizzle-orm';
import { captureClosure, readFkRuleEdges, type ChildRowDelta } from './ipo-merge-restore';
import type { MovedRowSnapshot } from './merge-moved-rows';

/**
 * The tables whose rows a reader sees, each with what makes two rows of one IPO "the same thing" (`[]` = one row per
 * IPO). A table has no way in without a key, so a disagreement cannot pass as two different rows. Anything not
 * listed keeps its earlier rule (deleted, or holds the merge).
 */
const SAME_THING: Readonly<Record<string, readonly string[]>> = {
  subscriptions: ['timestamp', 'scope'],
  gmp_records: ['timestamp', 'source'],
  ipo_demand_graph: ['timestamp', 'exchange', 'price_point', 'is_cut_off'],
  ipo_details: [],
  financial_data: [],
  ipo_financials: [],
  listing_performance: [],
  financial_statements: ['fiscal_year', 'basis'],
  documents: ['type', 'media_type', 'exchange', 'sequence_number'],
  peer_companies: ['normalized_name'],
  ipo_intermediaries: ['role', 'normalized_name'],
  promoters: ['normalized_name'],
  ipo_valuation: ['pricing_event'],
  ipo_risk_factors: ['heading_hash'],
  ipo_kpis: ['name', 'period_label'],
  ipo_reservation: ['category'],
  ipo_selling_shareholders: ['normalized_name'],
  ipo_shareholding: ['holder_class'],
  anchor_investors: [],
  promoter_acquisition_ranges: ['period'],
};

export const MOVABLE_CHILD_TABLES: ReadonlySet<string> = new Set(Object.keys(SAME_THING));

/** Bookkeeping: never a statement about the IPO, so never compared and never copied. */
const BOOKKEEPING = new Set(['id', 'ipo_id', 'created_at', 'updated_at', 'last_updated', 'last_verified_at', 'data_source']);
/** Market readings and the name copy differ between two rows read at different times: not a contradiction. */
const VOLATILE_LISTING =
  /^(current_|day_|since_listing_|last_traded_price$|previous_close_price$|company_name$)/;

type Row = Record<string, unknown>;

export interface ChildMovePlan {
  /** Dropped-row ids that move to the survivor as they are. */
  move: string[];
  /** Survivor blanks to fill from the duplicate that is then deleted. */
  fill: { keepId: string; columns: string[]; fromId: string }[];
  /** Dropped-row ids the survivor already states. */
  duplicate: string[];
  contradictions: string[];
}

const blank = (v: unknown) => v === null || v === undefined || v === '';
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function planChildMove(table: string, keepRows: Row[], dropRows: Row[]): ChildMovePlan {
  const plan: ChildMovePlan = { move: [], fill: [], duplicate: [], contradictions: [] };
  const key = SAME_THING[table];
  if (!key) throw new Error(`no row key for child table ${table}: it cannot be moved`);
  const ignored = (c: string) => BOOKKEEPING.has(c) || (table === 'listing_performance' && VOLATILE_LISTING.test(c));
  // Survivor rows as they will stand, so two dropped rows of one time are checked against each other's fills.
  const state = keepRows.map((r) => ({ ...r }));
  for (const d of dropRows) {
    const columns = Object.keys(d).filter((c) => !ignored(c));
    const twins = state.filter((k) => key.every((c) => same(k[c], d[c])));
    if (twins.length === 0) {
      plan.move.push(String(d.id));
      continue;
    }
    // Several survivor rows can share a time: the duplicate belongs to one that does not disagree with it.
    const clashesWith = (k: Row) => columns.filter((c) => !blank(k[c]) && !blank(d[c]) && !same(k[c], d[c]));
    const twin = twins.find((k) => clashesWith(k).length === 0);
    if (!twin) {
      const at = key.map((c) => `${c}=${String(d[c])}`).join(' ') || 'the one row';
      plan.contradictions.push(`${table} (${at}): ${clashesWith(twins[0]).join(', ')} differ`);
      continue;
    }
    const gaps = columns.filter((c) => blank(twin[c]) && !blank(d[c]));
    if (gaps.length > 0) {
      plan.fill.push({ keepId: String(twin.id), columns: gaps, fromId: String(d.id) });
      for (const c of gaps) twin[c] = d[c];
    }
    plan.duplicate.push(String(d.id));
  }
  return plan;
}

type Exec = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };
const rowsOf = <T>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? []) as T[];

async function readRows(tx: Exec, table: string, ipoId: string): Promise<Row[]> {
  return rowsOf<{ row: string }>(
    await tx.execute(sql`select to_jsonb(t.*)::text as row from ${sql.identifier(table)} t where t.ipo_id = ${ipoId} order by t.id`)
  ).map((r) => JSON.parse(r.row) as Row);
}

export async function readChildMovePlans(tx: Exec, keepId: string, dropId: string, tables: string[]): Promise<Map<string, ChildMovePlan>> {
  const out = new Map<string, ChildMovePlan>();
  for (const table of tables) out.set(table, planChildMove(table, await readRows(tx, table, keepId), await readRows(tx, table, dropId)));
  return out;
}

export interface MovedTable {
  table: string;
  repointedIds: string[];
  /** Deleted duplicates, whole, as jsonb text: the unmerge re-inserts them. */
  deletedRows: string[];
}

const idList = (ids: string[]) => sql`any(array(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)))`;

async function rowText(tx: Exec, table: string, id: string): Promise<string> {
  return rowsOf<{ row: string }>(await tx.execute(sql`select to_jsonb(t.*)::text as row from ${sql.identifier(table)} t where t.id::text = ${id}`))[0]!.row;
}

/** Inside the merge transaction, after both `ipos` rows are locked. Throws on a contradiction. */
export async function applyChildMove(
  tx: Exec,
  keepId: string,
  dropId: string,
  tables: string[]
): Promise<{ moved: MovedTable[]; filled: ChildRowDelta[]; movedRows: MovedRowSnapshot[] }> {
  const plans = await readChildMovePlans(tx, keepId, dropId, tables);
  const clashes = [...plans.values()].flatMap((p) => p.contradictions);
  if (clashes.length > 0) throw new Error(`the two rows' child data disagree: ${clashes.join('; ')}`);
  const moved: MovedTable[] = [];
  const filled: ChildRowDelta[] = [];
  const movedRowKeys: { table: string }[] = [];
  // Every row that moves or is dropped, whole and with its dependants, BEFORE the first write: a later refresh may
  // delete a moved row, and the unmerge can only put back what the log holds.
  const edges = await readFkRuleEdges(tx);
  const movedRows: MovedRowSnapshot[] = [];
  const snapshot = async (table: string, id: string, row: string, duplicate = false) => {
    const c = await captureClosure(tx, edges, [{ table, rows: [row] }]);
    movedRows.push({ table, id, duplicate, rows: c.deletedRows, nulledRefs: c.nulledRefs });
  };
  for (const [table, plan] of plans) {
    for (const id of plan.move) await snapshot(table, id, await rowText(tx, table, id));
    for (const id of plan.duplicate) await snapshot(table, id, await rowText(tx, table, id), true);
  }
  for (const [table, plan] of plans) {
    const t = sql.identifier(table);
    // One logged change per survivor row (first before, last after): the unmerge reverses each row once.
    const changed = new Map<string, ChildRowDelta['updated'][number]>();
    for (const f of plan.fill) {
      const before = changed.get(f.keepId)?.before ?? (await rowText(tx, table, f.keepId));
      await tx.execute(sql`
        update ${t} k set (${sql.join(f.columns.map((c) => sql.identifier(c)), sql`, `)}) =
          row(${sql.join(f.columns.map((c) => sql`d.${sql.identifier(c)}`), sql`, `)})
        from ${t} d where k.id::text = ${f.keepId} and d.id::text = ${f.fromId}
      `);
      changed.set(f.keepId, { before, after: await rowText(tx, table, f.keepId) });
    }
    const updated = [...changed.values()];
    if (updated.length) filled.push({ table, pk: ['id'], deleted: [], inserted: [], updated, fill: true });
    const deletedRows = plan.duplicate.length
      ? rowsOf<{ row: string }>(
          await tx.execute(sql`delete from ${t} d where d.id::text = ${idList(plan.duplicate)} returning to_jsonb(d.*)::text as row`)
        ).map((r) => r.row)
      : [];
    if (plan.move.length) {
      await tx.execute(sql`update ${t} d set ipo_id = ${keepId} where d.id::text = ${idList(plan.move)}`);
      movedRowKeys.push({ table });
    }
    if (plan.move.length || deletedRows.length) moved.push({ table, repointedIds: plan.move, deletedRows });
  }
  // The moved rows keep the record of where their values came from, unless the survivor has its own.
  const tablesWithMoves = [...movedRowKeys.map((m) => m.table), ...filled.map((f) => f.table)];
  if (tablesWithMoves.length) {
    const sources = rowsOf<{ id: string; row: string }>(
      await tx.execute(sql`
        select f.id::text as id, to_jsonb(f.*)::text as row from field_sources f
        where f.ipo_id = ${dropId} and f.table_name = ${idList(tablesWithMoves)}
          and not exists (select 1 from field_sources s where s.ipo_id = ${keepId} and s.table_name = f.table_name
                            and s.row_key = f.row_key and s.field_name = f.field_name)
      `)
    );
    const ids = sources.map((r) => r.id);
    for (const s of sources) await snapshot('field_sources', s.id, s.row);
    if (ids.length) await tx.execute(sql`update field_sources f set ipo_id = ${keepId} where f.id::text = ${idList(ids)}`);
    if (ids.length) moved.push({ table: 'field_sources', repointedIds: ids, deletedRows: [] });
  }
  return { moved, filled, movedRows };
}
