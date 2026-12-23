/**
 * Row E-unmerge-missed-tables: document-read rows that carry no `field_sources` record of which document wrote them.
 * The proof is the document's own receipts (`document_field_receipts`, OD-73 "identical"): a row written since the
 * merge that a returned document prints and none of the survivor's documents prints is the other IPO's.
 *  - ipo_selling_shareholders, ipo_reservation: a read replaces the whole set, so one such row means the whole set;
 *    the reservation has no receipts of its own, its proof is the offered-share columns read from the same table.
 *  - brlm_track_record: the row is a true fact of that IPO's advertisement, so it goes back to that IPO.
 *  - anchor_investors: the anchor report leaves no receipts; a returned anchor report is the proof, also when the
 *    survivor holds one too (which of the two wrote the row is not recorded, so it is read again).
 * A row no document accounts for is listed, never guessed. A table a person holds is left.
 */
import { sql } from 'drizzle-orm';

type Exec = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };
type Sql = ReturnType<typeof sql>;
const rowsOf = <T>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? []) as T[];
const textList = (values: string[]) => sql`array(select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;

export const ROW_SET_TABLES = ['ipo_selling_shareholders', 'ipo_reservation', 'brlm_track_record', 'anchor_investors'] as const;
export type RowSetTable = (typeof ROW_SET_TABLES)[number];

export interface RowSetPlan {
  table: RowSetTable;
  /** Rows of the survivor to delete (brlm_track_record: to give back to `dropId`). */
  ids: string[];
}

export interface RowSetResult {
  plans: RowSetPlan[];
  setByHand: RowSetTable[];
  sourceUnknown: RowSetTable[];
  rereadDocumentIds: string[];
}

interface Found {
  id: string;
  from_returned: boolean;
  from_own: boolean;
}

/**
 * Receipts are text, and SQL may test the conditions of a WHERE in any order, so a cast sits inside a CASE:
 * a text cell (a name, a registrar) reads as no number instead of failing the whole unmerge.
 */
const asNumber = (value: Sql) => sql`case when ${value} ~ ${'^-?[0-9]+([.][0-9]+)?$'} then (${value})::numeric end`;

/** A receipt of `docs` prints this cell of `rowKey` with another value: the stored row is not that document's row. */
const differs = (docId: Sql, table: string, rowKey: Sql, cells: [string, Sql][]) => sql`exists (
  select 1 from document_field_receipts x
   where x.document_id = ${docId} and x.table_name = ${table} and x.row_key = ${rowKey}
     and (${sql.join(cells.map(([field, stored]) => sql`(x.field_name = ${field} and ${asNumber(sql`x.value`)} is distinct from (${stored})::numeric)`), sql` or `)}))`;

export async function planReturnedRowSets(
  tx: Exec,
  input: { mergeId: string; keepId: string; returningDocumentIds: string[] }
): Promise<RowSetResult> {
  const { mergeId, keepId, returningDocumentIds: ids } = input;
  const out: RowSetResult = { plans: [], setByHand: [], sourceUnknown: [], rereadDocumentIds: [] };
  if (!ids.length) return out;
  const returned = sql`r.document_id::text = any(${textList(ids)})`;
  const own = sql`r.document_id in (select id from documents where ipo_id = ${keepId} and id::text <> all(${textList(ids)}))`;
  const since = (column: Sql) => sql`${column} > (select merged_at from ipo_merge_log where id = ${mergeId})`;

  const sellerPrinted = (docs: Sql) => sql`exists (
    select 1 from document_field_receipts r
     where ${docs} and r.table_name = 'ipo_selling_shareholders' and r.row_key = t.normalized_name
       and not ${differs(sql`r.document_id`, 'ipo_selling_shareholders', sql`t.normalized_name`, [
         ['sharesOffered', sql`t.shares_offered`],
         ['amountInr', sql`t.amount_inr`],
       ])})`;

  const offeredColumn = sql`case t.category when 'QIB' then 'qibSharesOffered' when 'NII' then 'niiSharesOffered'
    when 'RETAIL' then 'retailSharesOffered' when 'EMPLOYEE' then 'employeeSharesOffered' end`;
  const reservationPrinted = (docs: Sql) => sql`exists (
    select 1 from document_field_receipts r
     where ${docs} and r.table_name = 'ipo_details' and r.row_key = '' and r.field_name = ${offeredColumn}
       and ${asNumber(sql`r.value`)} = t.shares)`;

  const brlmPrinted = (docs: Sql) => sql`exists (
    select 1 from document_field_receipts r
     where ${docs} and r.table_name = 'brlm_track_record' and r.field_name = 'brlmName' and r.value = btrim(t.brlm_name)
       and right(r.row_key, 11) = ':' || t.as_of_date::text
       and not ${differs(sql`r.document_id`, 'brlm_track_record', sql`r.row_key`, [
         ['issues3y', sql`t.issues_3y`],
         ['closedBelowIssuePrice', sql`t.closed_below_issue_price`],
       ])})`;

  const anchorReport = (docs: Sql) => sql`exists (
    select 1 from documents r2 where r2.type = 'ANCHOR_ALLOCATION_REPORT' and r2.ipo_id = ${keepId} and ${docs})`;

  const found: Record<RowSetTable, Sql> = {
    ipo_selling_shareholders: sql`select t.id::text as id, ${sellerPrinted(returned)} as from_returned, ${sellerPrinted(own)} as from_own
      from ipo_selling_shareholders t where t.ipo_id = ${keepId} and ${since(sql`t.created_at`)}`,
    ipo_reservation: sql`select t.id::text as id, ${reservationPrinted(returned)} as from_returned, ${reservationPrinted(own)} as from_own
      from ipo_reservation t where t.ipo_id = ${keepId} and ${since(sql`t.created_at`)}`,
    brlm_track_record: sql`select t.id::text as id, ${brlmPrinted(returned)} as from_returned, ${brlmPrinted(own)} as from_own
      from brlm_track_record t where t.source_ipo_id = ${keepId} and ${since(sql`t.updated_at`)}`,
    anchor_investors: sql`select t.id::text as id,
        ${anchorReport(sql`r2.id::text = any(${textList(ids)})`)} as from_returned,
        (not ${anchorReport(sql`r2.id::text = any(${textList(ids)})`)}
         and ${anchorReport(sql`r2.id::text <> all(${textList(ids)})`)}) as from_own
      from anchor_investors t where t.ipo_id = ${keepId} and ${since(sql`t.updated_at`)}`,
  };

  for (const table of ROW_SET_TABLES) {
    const rows = rowsOf<Found>(await tx.execute(found[table]));
    if (!rows.length) continue;
    const others = rows.filter((r) => r.from_returned && !r.from_own);
    // a track record row stands alone; the other three are one set from one read
    const wholeSet = table !== 'brlm_track_record';
    const unknown = wholeSet ? !rows.some((r) => r.from_own) : rows.some((r) => !r.from_returned && !r.from_own);
    if (!others.length) {
      if (unknown) out.sourceUnknown.push(table);
      continue;
    }
    const [held] = rowsOf<{ n: number }>(
      await tx.execute(sql`
        select count(*)::int as n from field_protection_metadata
         where ipo_id = ${keepId} and is_protected and table_name = ${table}`)
    );
    if (held.n > 0) {
      out.setByHand.push(table);
      continue;
    }
    out.plans.push({ table, ids: (wholeSet ? rows : others).map((r) => r.id) });
  }

  if (out.plans.length) {
    const tables = new Set(out.plans.map((p) => p.table));
    const printedAs = [...tables].map((t) => (t === 'ipo_reservation' ? 'ipo_details' : t));
    out.rereadDocumentIds = rowsOf<{ id: string }>(
      await tx.execute(sql`
        select d.id::text as id from documents d
         where d.ipo_id = ${keepId} and d.id::text <> all(${textList(ids)}) and d.is_active is not false
           and d.extraction_status = 'COMPLETED' and d.purged_unread = false
           and (exists (select 1 from document_field_receipts r where r.document_id = d.id and r.table_name = any(${textList(printedAs)}))
                ${tables.has('anchor_investors') ? sql`or d.type = 'ANCHOR_ALLOCATION_REPORT'` : sql``})
         order by 1`)
    ).map((r) => r.id);
  }
  return out;
}

/** Writes the plan, inside the unmerge transaction. Only the rows seen before the unmerge wrote anything. */
export async function applyReturnedRowSets(tx: Exec, keepId: string, dropId: string, plans: RowSetPlan[]): Promise<void> {
  for (const { table, ids } of plans) {
    if (table === 'brlm_track_record') {
      await tx.execute(sql`
        update brlm_track_record set source_ipo_id = ${dropId}, updated_at = now()
         where source_ipo_id = ${keepId} and id::text = any(${textList(ids)})`);
    } else {
      await tx.execute(sql`delete from ${sql.identifier(table)} where ipo_id = ${keepId} and id::text = any(${textList(ids)})`);
    }
  }
}
