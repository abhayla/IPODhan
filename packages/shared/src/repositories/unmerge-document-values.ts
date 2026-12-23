/**
 * Row E-id-unmerge-doc-values: after an unmerge, a value the survivor read from the other IPO's document is that
 * IPO's figure. It is blanked and asked again. The record of which document wrote a value is
 * `field_sources.data_lineage` (documentId, else sourceSha). A document value with no such record is listed, never
 * guessed; a value a person set, or holds, stays. Other sources are not touched.
 *
 * `planReturnedDocumentValues` reads only, BEFORE the unmerge writes anything, so a dry run reports the same list.
 */
import { getTableColumns, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import * as schema from '../db/schema';
import { LIST_HOLD_FIELD } from '../services/admin-list-hold';
import { syncBrlmChildRows } from '../services/brlm-child-row-sync';
import type { PlanManifest } from '../services/plan-invalidating-rebuild';
import { ROW_SET_TABLES, planReturnedRowSets, applyReturnedRowSets, type RowSetPlan } from './unmerge-row-sets';

type Exec = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };
const rowsOf = <T>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? []) as T[];
const textList = (values: string[]) => sql`array(select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;

export interface DocumentValueRef {
  tableName: string;
  rowKey: string;
  fieldName: string;
}

export interface ReturnedDocumentValues {
  blanked: DocumentValueRef[];
  /** Read from a returned document, but a person set or holds it: left as it is. */
  setByHand: DocumentValueRef[];
  /** A document value written since the merge whose document is not recorded (fieldName '*' = whole rows). */
  sourceUnknown: DocumentValueRef[];
  /** Read from a returned document, but the column cannot be empty: left, to be checked by hand. */
  cannotBlank: DocumentValueRef[];
  /** The survivor's own documents queued to be read again, for what only a document read can write. */
  rereadDocumentIds: string[];
}

export const emptyDocumentValues = (): ReturnedDocumentValues => ({
  blanked: [], setByHand: [], sourceUnknown: [], cannotBlank: [], rereadDocumentIds: [],
});

const oneRowTables = (): Record<string, PgTable> => ({
  ipos: schema.ipos,
  ipo_details: schema.ipoDetails,
  financial_data: schema.financialData,
  listing_performance: schema.listingPerformance,
  ipo_financials: schema.ipoFinancials,
  anchor_investors: schema.anchorInvestors,
});

/** Multi-row tables a document writes, with each table's `field_sources.row_key` form (child-row-keys.ts). */
const listTables = (): Record<string, { table: PgTable; rowKey: ReturnType<typeof sql> }> => ({
  financial_statements: { table: schema.financialStatements, rowKey: sql`t.fiscal_year::text || ':' || t.basis::text` },
  ipo_valuation: { table: schema.ipoValuation, rowKey: sql`t.pricing_event::text` },
  promoters: { table: schema.promoters, rowKey: sql`t.normalized_name` },
  peer_companies: { table: schema.peerCompanies, rowKey: sql`t.normalized_name` },
  ipo_intermediaries: { table: schema.ipoIntermediaries, rowKey: sql`t.role::text || ':' || t.normalized_name` },
  ipo_risk_factors: { table: schema.ipoRiskFactors, rowKey: sql`t.heading_hash` },
  promoter_acquisition_ranges: { table: schema.promoterAcquisitionRanges, rowKey: sql`t.period::text` },
  ipo_shareholding: { table: schema.ipoShareholding, rowKey: sql`t.holder_class` },
});

/** Every table the unmerge looks into; unmerge-document-coverage.integration.test.ts holds it to the persisters. */
export const UNMERGE_DOCUMENT_TABLES: readonly string[] = [...Object.keys(oneRowTables()), ...Object.keys(listTables()), ...ROW_SET_TABLES];

/** Tables the field walk refills from a document's receipts; every other table is written only by reading a document. */
const WALK_REFILLED = new Set(['ipos', 'ipo_details']);

const columnOf = (table: PgTable, fieldName: string) =>
  (getTableColumns(table) as Record<string, { name: string; notNull: boolean }>)[fieldName];

const snake = (name: string) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

interface Source {
  table_name: string;
  row_key: string;
  field_name: string;
  by_hand: boolean;
  returned: boolean;
}

export interface DocumentValuePlan {
  report: ReturnedDocumentValues;
  /** Lists with no per-row record: every row goes. */
  wholeLists: string[];
  /** Rows with no `field_sources` record, proven by document receipts (unmerge-row-sets.ts). */
  rowSets: RowSetPlan[];
}

export async function planReturnedDocumentValues(
  tx: Exec,
  input: { mergeId: string; keepId: string; returningDocumentIds: string[]; carriedFields: string[] }
): Promise<DocumentValuePlan> {
  const { mergeId, keepId, returningDocumentIds: ids, carriedFields } = input;
  const report = emptyDocumentValues();
  const wholeLists: string[] = [];
  const sinceMerge = (column: ReturnType<typeof sql>) => sql`${column} > (select merged_at from ipo_merge_log where id = ${mergeId})`;
  // a copy of the same file that the survivor holds itself proves nothing about which row a value came from
  const shas = rowsOf<{ sha256: string }>(
    await tx.execute(sql`
      select distinct sha256 from documents where ipo_id = ${keepId} and id::text = any(${textList(ids)}) and sha256 is not null
      except select sha256 from documents where ipo_id = ${keepId} and id::text <> all(${textList(ids)})`)
  ).map((r) => r.sha256);

  const sources = rowsOf<Source>(
    await tx.execute(sql`
      select f.table_name, f.row_key, f.field_name,
             (f.source::text = 'ADMIN' or exists (
                select 1 from field_protection_metadata p
                 where p.ipo_id = f.ipo_id and p.is_protected and p.table_name = f.table_name
                   and p.field_name in (f.field_name, ${LIST_HOLD_FIELD}))) as by_hand,
             coalesce(f.data_lineage->>'documentId' = any(${textList(ids)}), false)
               or (f.data_lineage->>'documentId' is null and coalesce(f.data_lineage->>'sourceSha' = any(${textList(shas)}), false)) as returned
        from field_sources f
       where f.ipo_id = ${keepId} and ${sinceMerge(sql`f.updated_at`)}
         and (f.data_lineage->>'documentId' = any(${textList(ids)})
              or (f.data_lineage->>'documentId' is null and f.data_lineage->>'sourceSha' = any(${textList(shas)}))
              or (f.source::text = 'DRHP' and f.data_lineage->>'documentId' is null and f.data_lineage->>'sourceSha' is null))
       order by f.table_name, f.row_key, f.field_name`)
  );

  const keyed = new Set(
    rowsOf<{ table_name: string }>(
      await tx.execute(sql`select distinct table_name from field_sources where ipo_id = ${keepId} and row_key <> ''`)
    ).map((r) => r.table_name)
  );
  for (const s of sources) {
    const ref = { tableName: s.table_name, rowKey: s.row_key, fieldName: s.field_name };
    // one set from one anchor report, its counts NOT NULL: it goes or stays whole (unmerge-row-sets.ts)
    if (s.table_name === 'anchor_investors') continue;
    // a carried column is put back to its pre-merge value by the unmerge itself
    if (s.table_name === 'ipos' && carriedFields.includes(s.field_name)) continue;
    if (!s.returned) {
      if (!s.by_hand) report.sourceUnknown.push(ref);
      continue;
    }
    if (s.by_hand) {
      report.setByHand.push(ref);
      continue;
    }
    const oneRow = oneRowTables()[s.table_name];
    const list = listTables()[s.table_name];
    if (s.table_name === 'documents') continue; // the document itself goes back
    if (oneRow && s.row_key === '') {
      const column = columnOf(oneRow, s.field_name);
      // a record for a name that is no column (ipo_details.dataSource is bookkeeping) has nothing to blank
      if (!column) continue;
      (column.notNull ? report.cannotBlank : report.blanked).push(ref);
    } else if (list) {
      if (s.row_key === '' && s.field_name === 'rows') {
        if (!keyed.has(s.table_name)) wholeLists.push(s.table_name);
        else continue; // each row has its own record
      }
      report.blanked.push(ref);
    } else {
      report.cannotBlank.push(ref);
    }
  }

  // rows written since the merge into a document list that carries no record at all
  for (const name of Object.keys(listTables())) {
    const [n] = rowsOf<{ n: number }>(
      await tx.execute(sql`
        select count(*)::int as n from ${sql.identifier(name)} t
         where t.ipo_id = ${keepId} and ${sinceMerge(sql`t.created_at`)}
           and not exists (select 1 from field_sources f where f.ipo_id = t.ipo_id and f.table_name = ${name})`)
    );
    if (n.n > 0) report.sourceUnknown.push({ tableName: name, rowKey: '', fieldName: '*' });
  }

  const rowSets = await planReturnedRowSets(tx, { mergeId, keepId, returningDocumentIds: ids });
  const wholeSet = (tableName: string) => ({ tableName, rowKey: '', fieldName: 'rows' });
  report.blanked.push(...rowSets.plans.map((p) => wholeSet(p.table)));
  report.setByHand.push(...rowSets.setByHand.map(wholeSet));
  report.sourceUnknown.push(...rowSets.sourceUnknown.map(wholeSet));

  const reread = [...new Set(report.blanked.map((v) => v.tableName).filter((t) => !WALK_REFILLED.has(t)))];
  if (reread.length) {
    report.rereadDocumentIds = rowsOf<{ id: string }>(
      await tx.execute(sql`
        select d.id::text as id from documents d
         where d.ipo_id = ${keepId} and d.id::text <> all(${textList(ids)}) and d.is_active is not false
           and d.extraction_status = 'COMPLETED' and d.purged_unread = false
           and exists (select 1 from document_field_receipts r where r.document_id = d.id and r.table_name = any(${textList(reread)}))
         order by 1`)
    ).map((r) => r.id);
  }
  report.rereadDocumentIds = [...new Set([...report.rereadDocumentIds, ...rowSets.rereadDocumentIds])].sort();
  return { report, wholeLists, rowSets: rowSets.plans };
}

/** Writes the plan, inside the unmerge transaction. */
export async function blankReturnedDocumentValues(
  tx: Exec,
  keepId: string,
  plan: DocumentValuePlan,
  planManifest: PlanManifest | undefined,
  dropId: string
): Promise<void> {
  const { report, wholeLists, rowSets } = plan;
  await applyReturnedRowSets(tx, keepId, dropId, rowSets);
  const iposSet: Record<string, unknown> = {};
  for (const v of report.blanked) {
    // row sets are already written (applyReturnedRowSets); their record and plan rows are released below
    const rowSet = (ROW_SET_TABLES as readonly string[]).includes(v.tableName);
    const oneRow = oneRowTables()[v.tableName];
    const list = listTables()[v.tableName];
    const table = sql.identifier(v.tableName);
    if (rowSet) {
      await tx.execute(sql`delete from field_sources where ipo_id = ${keepId} and table_name = ${v.tableName}`);
    } else if (v.tableName === 'ipos') {
      iposSet[v.fieldName] = null;
      if (v.fieldName === 'registrar') iposSet.registrarId = null;
    } else if (oneRow) {
      await tx.execute(sql`update ${table} set ${sql.identifier(columnOf(oneRow, v.fieldName).name)} = null where ipo_id = ${keepId}`);
    } else if (wholeLists.includes(v.tableName)) {
      await tx.execute(sql`delete from ${table} where ipo_id = ${keepId}`);
    } else if (v.tableName === 'ipo_valuation' && v.rowKey === '') {
      // the persister records one row per pricing event, under the event's name
      await tx.execute(sql`delete from ipo_valuation where ipo_id = ${keepId} and pricing_event::text = ${v.fieldName}`);
    } else {
      const column = columnOf(list.table, v.fieldName);
      const where = sql`t.ipo_id = ${keepId} and ${list.rowKey} = ${v.rowKey}`;
      if (column && !column.notNull) await tx.execute(sql`update ${table} t set ${sql.identifier(column.name)} = null where ${where}`);
      else await tx.execute(sql`delete from ${table} t where ${where}`); // the row's own identity came from that document
    }
    await tx.execute(sql`
      delete from field_sources where ipo_id = ${keepId} and table_name = ${v.tableName} and row_key = ${v.rowKey} and field_name = ${v.fieldName}`);
    const wholeTable = rowSet || (!oneRow && v.rowKey === '');
    await tx.execute(sql`
      update ipo_field_plan set state = 'PENDING', next_due_at = now(), reason_code = null, cause = 'unmerge: its document went back to the restored IPO',
        chosen_source = null, chosen_rank = null, chosen_document_id = null, chosen_document_type = null, chosen_sha256 = null,
        chosen_page = null, chosen_confirmed_at = null, superseded_by = null, reopened_under_policy = null, updated_at = now()
      where ipo_id = ${keepId} and table_name = ${v.tableName}
        ${wholeTable ? sql`` : sql`and row_key = ${v.rowKey} and field_name in (${v.fieldName}, ${snake(v.fieldName)})`}`);
  }
  if (Object.keys(iposSet).length) {
    // `ipos` is written only through the write-and-rebuild door (write ratchet, OD-49)
    const { writeIposRebuildingPlanInTx } = await import('../services/plan-invalidating-rebuild');
    await writeIposRebuildingPlanInTx(tx as never, keepId, { ...iposSet, updatedAt: sql`now()` }, planManifest);
    if ('leadManagers' in iposSet) await syncBrlmChildRows(tx as never, keepId, []);
  }
  if (report.rereadDocumentIds.length) {
    await tx.execute(sql`
      update documents set extraction_status = 'PENDING' where ipo_id = ${keepId} and id::text = any(${textList(report.rereadDocumentIds)})`);
  }
}
