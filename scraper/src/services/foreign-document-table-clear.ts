/**
 * Table rows another company's document wrote (requirement 11.3, OD-177): the part of the repair in
 * foreign-document-repair.ts that covers child tables, inside that repair's own transaction.
 *
 * Which document wrote a row is read from `document_field_receipts` (document, table, row key, column, value). A
 * stored cell is the foreign document's only when it still holds the value that document printed and no document of
 * this IPO printed it too. A row or cell that cannot be proven that way is left and counted, never guessed.
 * Kept: admin rows and holds, hidden IPOs, a value a later source wrote.
 */
import { getTableColumns, sql, type SQL } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import { CHITTORGARH_FILL_METHOD } from '@ipodhan/shared/utils/chittorgarh-fill';
import { reservationFingerprint } from './chittorgarh-issue-structure-plan.js';
import { sellerFingerprint } from './chittorgarh-sellers-plan.js';
import { financialStatementsRowKey, ipoValuationRowKey } from './child-row-keys.js';
import type { RereadExecutor } from './reread-answer-clear.js';

type Row = Record<string, unknown>;
const rowsOf = (res: { rows: unknown[] }): Row[] => res.rows as Row[];

interface ChildTable {
  name: string;
  columns: Record<string, { name: string; notNull: boolean }>;
  /** `list`: a row is one named thing and goes as a whole. `cells`: a fixed key whose columns are merged. */
  kind: 'list' | 'cells';
  rowKey: (row: Row) => string | null;
}

const child = (name: string, table: Parameters<typeof getTableColumns>[0], kind: ChildTable['kind'], rowKey: ChildTable['rowKey']): ChildTable => ({
  name, kind, rowKey, columns: getTableColumns(table) as ChildTable['columns'],
});
const str = (v: unknown): string | null => (v == null || v === '' ? null : String(v));

/** Every per-IPO table the filing persister writes rows into. */
export const FOREIGN_CHILD_TABLES: readonly ChildTable[] = [
  child('promoters', schema.promoters, 'list', (r) => str(r.normalized_name)),
  child('peer_companies', schema.peerCompanies, 'list', (r) => str(r.normalized_name)),
  child('ipo_intermediaries', schema.ipoIntermediaries, 'list', (r) => (str(r.normalized_name) ? `${r.role}:${r.normalized_name}` : null)),
  child('ipo_risk_factors', schema.ipoRiskFactors, 'list', (r) => str(r.heading_hash)),
  child('ipo_selling_shareholders', schema.ipoSellingShareholders, 'list', (r) => str(r.normalized_name)),
  child('financial_statements', schema.financialStatements, 'cells', (r) => financialStatementsRowKey(Number(r.fiscal_year), str(r.basis))),
  child('ipo_valuation', schema.ipoValuation, 'cells', (r) => ipoValuationRowKey(str(r.pricing_event))),
  child('promoter_acquisition_ranges', schema.promoterAcquisitionRanges, 'cells', (r) => str(r.period)),
  child('ipo_reservation', schema.ipoReservation, 'cells', (r) => str(r.category)),
  child('ipo_shareholding', schema.ipoShareholding, 'cells', (r) => str(r.holder_class)),
];

/** Columns that identify a row or describe its bookkeeping: never blanked, never counted as a value. */
const NOT_A_VALUE = new Set([
  'id', 'ipoId', 'createdAt', 'updatedAt', 'sourceRowId', 'lastUpdated', 'dataSource', 'sourceDocumentType', 'isConsolidated',
  'fiscalYear', 'basis', 'unit', 'pricingEvent', 'period', 'category', 'holderClass', 'role', 'normalizedName', 'headingHash', 'seq',
]);

export interface ForeignTableClearResult {
  /** `table[rowKey]` for a removed row, `table[rowKey].column` for a blanked value. */
  cleared: string[];
  held: string[];
  laterSource: string[];
  ownDocumentAgrees: string[];
  /** Rows the foreign document may have written but nothing stored proves it: left as they are. */
  unproven: string[];
  reopenedPlanRows: number;
}

export interface ForeignTableClearContext {
  ipoId: string;
  documentId: string;
  documentSha256: string | null;
  /** Every proven-foreign document of this IPO: none of them counts as "our own document printed this". */
  foreignIds: readonly string[];
  apply: boolean;
  cause: string;
  ruleId: string;
  sameValue: (a: string, b: string) => boolean;
}

/** rowKey -> column (property name) -> the values printed. */
type Printed = Map<string, Map<string, string[]>>;

function printedBy(receipts: Row[]): Map<string, Printed> {
  const out = new Map<string, Printed>();
  for (const r of receipts) {
    if (r.value == null) continue;
    const [table, key, field] = [String(r.table_name), String(r.row_key), String(r.field_name)];
    const rows = out.get(table) ?? out.set(table, new Map()).get(table)!;
    const fields = rows.get(key) ?? rows.set(key, new Map()).get(key)!;
    fields.set(field, [...(fields.get(field) ?? []), String(r.value)]);
  }
  return out;
}

const asText = (v: unknown): string => (typeof v === 'object' ? JSON.stringify(v) : String(v));

/** `changed`: cells that no longer hold what the document printed and nothing else accounts for. Kept, counted. */
export type ForeignRowDecision = { changed?: string[] } & (
  | { action: 'remove' | 'blank'; fields: string[] }
  | { action: 'untouched' | 'held' | 'laterSource' | 'ownAgrees' | 'unproven'; fields?: never }
);

/** One stored row against what the foreign document and this IPO's own documents printed for its row key. Pure. */
export function decideForeignRow(input: {
  table: Pick<ChildTable, 'kind' | 'columns'>;
  row: Row;
  printed: Map<string, string[]>;
  ownRow: Map<string, string[]> | undefined;
  /** Admin row, admin protection or hidden IPO. */
  held: boolean;
  /** A later source rewrote the whole list. */
  rewritten: boolean;
  /** Columns of this row whose current record names a later source. */
  laterFields: ReadonlySet<string>;
  sameValue: (a: string, b: string) => boolean;
}): ForeignRowDecision {
  const { table, row, printed, ownRow } = input;
  const stored = (field: string): unknown => (table.columns[field] ? row[table.columns[field].name] : null);
  const matches = (values: readonly string[] | undefined, field: string): boolean =>
    (values ?? []).some((v) => input.sameValue(v, asText(stored(field))));
  const held = [...printed].filter(([field]) => stored(field) != null);
  const matched = held.filter(([field, values]) => matches(values, field)).map(([field]) => field);
  const differs = held.length - matched.length;
  const values = matched.filter((f) => !NOT_A_VALUE.has(f));
  if (values.length === 0 && differs === 0) return { action: 'untouched' };
  if (input.held) return { action: 'held' };
  if (input.rewritten) return { action: 'laterSource' };

  if (table.kind === 'list' && !ownRow) {
    // The whole row is the foreign document's only while it still holds everything that document printed.
    return differs > 0 || input.laterFields.size > 0 ? { action: 'unproven' } : { action: 'remove', fields: [] };
  }
  const ownAgrees = (field: string): boolean => matches(ownRow?.get(field), field);
  const changed = held
    .map(([field]) => field)
    .filter((f) => !NOT_A_VALUE.has(f) && !matched.includes(f) && !ownAgrees(f) && !input.laterFields.has(f));
  const counted = changed.length > 0 ? { changed } : {};
  const fields = values.filter((f) => !table.columns[f].notNull && !ownAgrees(f) && !input.laterFields.has(f));
  if (fields.length === 0) {
    if (values.some((f) => input.laterFields.has(f))) return { action: 'laterSource', ...counted };
    return values.some(ownAgrees) ? { action: 'ownAgrees', ...counted } : { action: 'untouched', ...counted };
  }
  const left = Object.entries(table.columns).some(
    ([field, c]) => !c.notNull && !NOT_A_VALUE.has(field) && !fields.includes(field) && row[c.name] != null
  );
  return table.kind === 'cells' && !left ? { action: 'remove', fields: [] } : { action: 'blank', fields, ...counted };
}

type Fingerprint = (rows: readonly { id: string }[]) => string;

/** The lists the Chittorgarh issue-structure fill records by the ids of the rows it inserted. */
const FILL_FINGERPRINT: Record<string, Fingerprint> = {
  ipo_reservation: reservationFingerprint as Fingerprint,
  ipo_selling_shareholders: sellerFingerprint,
};

/**
 * The filing persister replaces these two lists without touching their 'rows' record, so the fill's record can
 * outlive its rows: it counts only while the stored rows are still the ones it names.
 */
function stillDescribes(table: string, record: Row, stored: Row[]): boolean {
  const fingerprint = FILL_FINGERPRINT[table];
  if (!fingerprint || record.source !== 'CHITTORGARH' || record.method !== CHITTORGARH_FILL_METHOD) return true;
  return record.value === fingerprint(stored.map((s) => ({ id: String(s.id) })));
}

export async function clearForeignDocumentTables(tx: RereadExecutor, ctx: ForeignTableClearContext): Promise<ForeignTableClearResult> {
  const { ipoId, documentId, apply, cause } = ctx;
  const result: ForeignTableClearResult = { cleared: [], held: [], laterSource: [], ownDocumentAgrees: [], unproven: [], reopenedPlanRows: 0 };
  const foreignIds = ctx.foreignIds.join(',');
  const foreign = printedBy(
    rowsOf(await tx.execute(sql`SELECT table_name, row_key, field_name, value FROM document_field_receipts WHERE document_id = ${documentId}::uuid AND row_key <> ''`))
  );
  const own = printedBy(
    rowsOf(
      await tx.execute(sql`
        SELECT r.table_name, r.row_key, r.field_name, r.value
          FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
         WHERE d.ipo_id = ${ipoId}::uuid AND d.is_active IS NOT FALSE AND r.row_key <> ''
           AND NOT (r.document_id::text = ANY(string_to_array(${foreignIds}, ',')))`)
    )
  );
  const retire = (tableName: string, where: SQL) =>
    tx.execute(sql`
      WITH gone AS (
        DELETE FROM field_sources WHERE ipo_id = ${ipoId}::uuid AND table_name = ${tableName} AND ${where} RETURNING *)
      INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
      SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${cause} FROM gone g`);
  const recordFailure = (tableName: string, field: string, rowKey: string, value: string) =>
    tx.execute(sql`
      INSERT INTO field_extraction_failures
        (ipo_id, table_name, field_name, row_key, document_id, document_sha256, rule_id, rank_attempted, extracted_value, cause)
      VALUES (${ipoId}::uuid, ${tableName}, ${field}, ${rowKey}, ${documentId}::uuid, ${ctx.documentSha256},
              ${ctx.ruleId}, 'DRHP', ${value.slice(0, 2000)}, ${cause})`);

  for (const t of FOREIGN_CHILD_TABLES) {
    const name = sql.identifier(t.name);
    const stored = rowsOf(await tx.execute(sql`SELECT t.id, to_jsonb(t) AS r FROM ${name} t WHERE t.ipo_id = ${ipoId}::uuid ORDER BY t.id FOR UPDATE`));
    if (stored.length === 0) continue;
    const provenance = rowsOf(
      await tx.execute(sql`
        SELECT row_key, field_name, source::text AS source, data_lineage->>'documentId' AS document_id,
               data_lineage->>'method' AS method, data_lineage->>'value' AS value
          FROM field_sources WHERE ipo_id = ${ipoId}::uuid AND table_name = ${t.name}`)
    );
    const listRecords = provenance.filter((p) => p.row_key === '');
    const namesDocument = listRecords.some((p) => p.document_id === documentId);
    const printedRows = foreign.get(t.name);
    if (!printedRows) {
      // The document could have written these (an older read recorded nothing): say so, never skip in silence.
      const listAccounts = listRecords.some((p) => !ctx.foreignIds.includes(String(p.document_id)) && stillDescribes(t.name, p, stored));
      const rowAccounted = (key: string | null): boolean =>
        key !== null && (Boolean(own.get(t.name)?.has(key)) ||
          // The Chittorgarh fill's allottee record is not a record of who wrote the row.
          provenance.some((p) => p.row_key === key && p.field_name !== 'maxAllottees'));
      const unsaid = namesDocument ? stored.length : listAccounts ? 0 : stored.filter((s) => !rowAccounted(t.rowKey(s.r as Row))).length;
      if (unsaid > 0) result.unproven.push(`${t.name}: ${unsaid} row(s) stay, nothing says which document wrote them`);
      continue;
    }
    // A list another source rewrote (a Chittorgarh or admin set) is that source's now.
    const rewrittenBy = listRecords.find((p) => p.field_name === 'rows' && p.source !== 'DRHP' && stillDescribes(t.name, p, stored))?.source;
    const tableHold = (await lockAndReadFieldHolds(tx, [ipoId], t.name)).get(ipoId);
    let changedRows = 0;
    let unproven = 0;
    let changedCells = 0;

    for (const s of stored) {
      const row = s.r as Row;
      const key = t.rowKey(row);
      const printed = key === null ? undefined : printedRows.get(key);
      if (key === null || !printed) continue;
      const label = `${t.name}[${key}]`;

      const rowHold = (await lockAndReadFieldHolds(tx, [ipoId], protectionTableName(t.name, key))).get(ipoId);
      const keyed = provenance.filter((p) => p.row_key === key);
      const decision = decideForeignRow({
        table: t, row, printed, ownRow: own.get(t.name)?.get(key), sameValue: ctx.sameValue,
        held: !tableHold || !rowHold || tableHold.hidden || tableHold.protectedFields.size > 0 || rowHold.protectedFields.size > 0 ||
          [...keyed, ...listRecords].some((p) => p.source === 'ADMIN'),
        rewritten: rewrittenBy !== undefined,
        laterFields: new Set(keyed.filter((p) => p.source !== 'DRHP').map((p) => String(p.field_name))),
      });
      if (t.kind === 'cells' || own.get(t.name)?.get(key)) changedCells += decision.changed?.length ?? 0;
      if (decision.action === 'untouched') continue;
      if (decision.action === 'held' || decision.action === 'laterSource' || decision.action === 'ownAgrees') {
        result[decision.action === 'ownAgrees' ? 'ownDocumentAgrees' : decision.action].push(label);
        continue;
      }
      if (decision.action === 'unproven') {
        unproven += 1;
        continue;
      }
      const blankable = decision.fields;
      const removeRow = decision.action === 'remove';

      changedRows += 1;
      if (removeRow) {
        result.cleared.push(label);
        if (!apply) continue;
        await tx.execute(sql`DELETE FROM ${name} WHERE id = ${String(s.id)}::uuid`);
        await recordFailure(t.name, 'rows', key, JSON.stringify(row));
        await retire(t.name, sql`row_key = ${key}`);
      } else {
        for (const field of blankable) result.cleared.push(`${label}.${field}`);
        if (!apply) continue;
        const columns = t.columns.updatedAt
          ? sql`, ${sql.identifier(t.columns.updatedAt.name)} = now()`
          : sql``;
        const sets = sql.join(blankable.map((f) => sql`${sql.identifier(t.columns[f].name)} = NULL`), sql`, `);
        await tx.execute(sql`UPDATE ${name} SET ${sets}${columns} WHERE id = ${String(s.id)}::uuid`);
        for (const field of blankable) {
          await recordFailure(t.name, field, key, asText(row[t.columns[field].name]));
          await retire(t.name, sql`row_key = ${key} AND field_name = ${field}`);
        }
      }
    }

    if (unproven > 0) result.unproven.push(`${t.name}: ${unproven} row(s) changed since the document wrote them`);
    if (changedCells > 0) result.unproven.push(`${t.name}: ${changedCells} cell(s) changed since the document wrote them`);
    if (!apply || changedRows === 0) continue;
    // The list's own record ('rows', or the valuation pricing event) still names the foreign document.
    await retire(t.name, sql`row_key = '' AND data_lineage->>'documentId' = ${documentId}`);
    const reopened = await tx.execute(sql`
      UPDATE ipo_field_plan
         SET state = 'PENDING', next_due_at = now(), reason_code = NULL, cause = ${cause}, updated_at = now()
       WHERE ipo_id = ${ipoId}::uuid AND table_name = ${t.name} AND state <> 'PENDING'
      RETURNING id`);
    result.reopenedPlanRows += reopened.rows.length;
  }
  return result;
}
