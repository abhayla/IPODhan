/**
 * The unmerge side of an OD-266 child move (row E-id-unmerge-gaps), so that an undo stays complete after the
 * survivor has lived on: rows the merge moved or dropped are logged whole and come back if a later write deleted
 * them; a survivor row the merge only filled gives back the filled columns and keeps everything written since.
 */
import { sql } from 'drizzle-orm';
import { MOVABLE_CHILD_TABLES } from './merge-child-move';
import { pkIdentitySql, pkMatchSql, type CapturedTableRows, type NulledRef } from './ipo-merge-restore';

type Exec = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };
type Sql = ReturnType<typeof sql>;
const rowsOf = <T>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? []) as T[];
const textList = (values: string[]) => sql`array(select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;

/** One moved or dropped row: itself and its cascade dependants, parents first, as they stood before the merge. */
export interface MovedRowSnapshot {
  table: string;
  id: string;
  /** Dropped as an exact duplicate (absent by design until the unmerge), not moved. */
  duplicate: boolean;
  rows: CapturedTableRows[];
  nulledRefs: NulledRef[];
}

/** The same, as read back from the log (the rows are parsed; they are re-read inside the database to restore). */
export type LoggedMovedRow = Omit<MovedRowSnapshot, 'rows'> & { rows: { table: string }[] };

export function movedRowsJson(moved: MovedRowSnapshot[]): string {
  const tables = (t: CapturedTableRows[]) => t.map((x) => `{"table":${JSON.stringify(x.table)},"rows":[${x.rows.join(',')}]}`).join(',');
  return `[${moved
    .map((m) => `{"table":${JSON.stringify(m.table)},"id":${JSON.stringify(m.id)},"duplicate":${m.duplicate},"rows":[${tables(m.rows)}],"nulledRefs":${JSON.stringify(m.nulledRefs)}}`)
    .join(',')}]`;
}

async function existingIds(tx: Exec, table: string, ids: string[]): Promise<Set<string>> {
  const r = rowsOf<{ id: string }>(
    await tx.execute(sql`select id::text as id from ${sql.identifier(table)} where id::text = any(${textList(ids)})`)
  );
  return new Set(r.map((x) => x.id));
}

/** The logged rows that no longer exist, with their position in the log. */
export async function missingMovedRows(tx: Exec, logged: LoggedMovedRow[]): Promise<{ index: number; row: LoggedMovedRow }[]> {
  const present = new Map<string, Set<string>>();
  for (const table of new Set(logged.map((m) => m.table))) {
    present.set(table, await existingIds(tx, table, logged.filter((m) => m.table === table).map((m) => m.id)));
  }
  return logged.map((row, index) => ({ index, row })).filter(({ row }) => !present.get(row.table)!.has(row.id));
}

/**
 * For a merge logged WITHOUT its moved rows: how many of the scraper-derived rows it moved are gone. Rows a person
 * made (`personTables`) are not counted: deleting one of those is that person's own choice.
 */
export async function lostMovedRows(
  tx: Exec,
  repointed: unknown,
  personTables: ReadonlySet<string>
): Promise<{ table: string; count: number }[]> {
  const entries = (Array.isArray(repointed) ? repointed : []) as { table: string; repointedIds: string[] }[];
  const lost: { table: string; count: number }[] = [];
  for (const { table, repointedIds } of entries) {
    if (personTables.has(table) || !(MOVABLE_CHILD_TABLES.has(table) || table === 'field_sources') || !repointedIds?.length) continue;
    const count = repointedIds.length - (await existingIds(tx, table, repointedIds)).size;
    if (count > 0) lost.push({ table, count });
  }
  return lost;
}

/** Links no two rows may share, whatever IPO they sit on: a later re-read of one makes a NEW row under it. */
const GLOBAL_LINK: Readonly<Record<string, string>> = { documents: 'url' };

export interface RefetchedRow {
  table: string;
  /** The logged row that is gone. */
  oldId: string;
  /** The row the survivor fetched under its link after the merge: the same thing, so it is what goes back. */
  newId: string;
}

/**
 * Of the moved rows that are gone, those the survivor has since fetched again. Only a row the survivor got AFTER the
 * merge counts; a link held by any other row stays a collision.
 */
export async function refetchedMovedRows(
  tx: Exec,
  gone: { index: number; row: LoggedMovedRow }[],
  mergeId: string,
  keepId: string
): Promise<RefetchedRow[]> {
  const out: RefetchedRow[] = [];
  for (const { index, row } of gone) {
    const link = GLOBAL_LINK[row.table];
    if (!link) continue;
    const t = sql.identifier(row.table);
    const own = row.rows.findIndex((x) => x.table === row.table);
    const [held] = rowsOf<{ id: string }>(
      await tx.execute(sql`
        select t.id::text as id from ipo_merge_log m
        cross join lateral jsonb_populate_recordset(null::${t}, m.restore_data->'movedRows'->${index}::int->'rows'->${own}::int->'rows') r
        join ${t} t on t.${sql.identifier(link)} = r.${sql.identifier(link)}
        where m.id = ${mergeId} and r.id::text = ${row.id} and t.ipo_id = ${keepId} and t.created_at > m.merged_at
      `)
    );
    if (held) out.push({ table: row.table, oldId: row.id, newId: held.id });
  }
  return out;
}

export const countByTable = (tables: string[]) =>
  [...new Set(tables)].map((table) => ({ table, count: tables.filter((t) => t === table).length }));

export const lostMovedMessage = (l: { table: string; count: number }) =>
  `${l.table}: ${l.count} moved row(s) were deleted after the merge and this merge did not keep them`;

export interface KeptNewer {
  table: string;
  id: string;
  columns: string[];
}

interface FillPart {
  table: string;
  pk: string[];
  /** The logged `updated` pairs, as an expression read inside the database. */
  upd: Sql;
}

const STAMPS = ['updated_at', 'last_updated', 'last_verified_at'];

interface FillColumn {
  id: string;
  n: number;
  col: string;
  filled: boolean;
  /** The row still exists. */
  live: boolean;
  as_merged: boolean;
  as_before: boolean;
}

async function fillColumns(tx: Exec, d: FillPart): Promise<FillColumn[]> {
  const t = sql.identifier(d.table);
  return rowsOf<FillColumn>(
    await tx.execute(sql`
      select ${pkIdentitySql(sql`(u.e->'after')`, d.pk)} as id, u.n::int as n, k.col,
             (u.e->'before'->k.col) is distinct from (u.e->'after'->k.col) as filled,
             l.j is not null as live,
             (l.j->k.col) is not distinct from (u.e->'after'->k.col) as as_merged,
             (l.j->k.col) is not distinct from (u.e->'before'->k.col) as as_before
      from jsonb_array_elements(${d.upd}) with ordinality u(e, n)
      cross join lateral jsonb_object_keys(u.e->'after') k(col)
      cross join lateral jsonb_populate_record(null::${t}, u.e->'after') r
      left join lateral (select to_jsonb(t.*) as j from ${t} t where ${pkMatchSql(sql`t`, sql`r`, d.pk)}) l on true
    `)
  );
}

/**
 * A filled column that now says something else blocks the undo (it can be forced). Any other column written since
 * the merge stays as it is and is reported, never dropped.
 */
export async function checkFill(tx: Exec, d: FillPart): Promise<{ drift: string[]; keptNewer: KeptNewer[] }> {
  const cols = await fillColumns(tx, d);
  const drift = [...new Set(cols.filter((c) => c.live && c.filled && !STAMPS.includes(c.col) && !c.as_merged && !c.as_before).map((c) => c.id))];
  const kept = new Map<string, string[]>();
  for (const c of cols) {
    if (!c.live) kept.set(c.id, ['(row deleted after the merge)']);
    else if (!c.filled && !c.as_merged && !STAMPS.includes(c.col)) kept.set(c.id, [...(kept.get(c.id) ?? []), c.col]);
  }
  return { drift, keptNewer: [...kept].map(([id, columns]) => ({ table: d.table, id, columns: columns.sort() })) };
}

/** Puts back only the columns the fill changed (a stamp only when nothing has written it since), then reads them back. */
export async function restoreFill(tx: Exec, d: FillPart): Promise<void> {
  const t = sql.identifier(d.table);
  const todo = (await fillColumns(tx, d)).filter((c) => c.live && c.filled && !(STAMPS.includes(c.col) && !c.as_merged));
  for (const n of new Set(todo.map((c) => c.n))) {
    const cols = todo.filter((c) => c.n === n).map((c) => c.col);
    await tx.execute(sql`
      update ${t} t set (${sql.join(cols.map((c) => sql.identifier(c)), sql`, `)}) =
        row(${sql.join(cols.map((c) => sql`r.${sql.identifier(c)}`), sql`, `)})
      from jsonb_array_elements(${d.upd}) with ordinality u(e, n),
        lateral jsonb_populate_record(null::${t}, u.e->'before') r
      where u.n = ${n} and ${pkMatchSql(sql`t`, sql`r`, d.pk)}
    `);
  }
  const off = (await fillColumns(tx, d)).filter((c) => todo.some((x) => x.n === c.n && x.col === c.col) && !c.as_before);
  if (off.length) {
    throw new Error(`unmergeDuplicate: ${d.table} filled columns did not restore exactly (${off.map((c) => `${c.id}.${c.col}`).join(', ')}) — rolled back`);
  }
}

/**
 * After an unmerge, the survivor must not point at a document that went back to the restored IPO (row
 * E-id-unmerge-refetch-state): what it wrote since the merge about that document is another row's now. Its fetch
 * state goes back to WANTED and its plan rows are asked again, so it reads its own copy. `asBeforeMerge` are the
 * rows the unmerge has just put back as they stood: those keep their pointer (OD-92 exact restore).
 */
export async function releaseSurvivorDocumentPointers(
  tx: Exec,
  keepId: string,
  dropId: string,
  asBeforeMerge: string[]
): Promise<{ table: string; count: number }[]> {
  const gone = sql`(select id from documents where ipo_id = ${dropId})`;
  const own = sql`ipo_id = ${keepId} and id::text <> all (${textList(asBeforeMerge)})`;
  const run = async (table: string, q: Sql) => ({ table, count: rowsOf(await tx.execute(q)).length });
  const released = [
    await run('document_fetch_state', sql`
      update document_fetch_state set state = 'WANTED', document_id = null, attempts = 0, attempted_at_stage = null,
        next_retry_at = null, blocked_since_at = null, extracted_at = null, extractor_version = null, filing_date = null, updated_at = now()
      where ${own} and document_id in ${gone} returning id`),
    await run('ipo_field_plan', sql`
      update ipo_field_plan set state = 'PENDING', next_due_at = now(), reason_code = null, cause = 'unmerge: its document went back to the restored IPO',
        chosen_source = null, chosen_rank = null, chosen_document_id = null, chosen_document_type = null, chosen_sha256 = null,
        chosen_page = null, chosen_confirmed_at = null, superseded_by = null, reopened_under_policy = null, updated_at = now()
      where ${own} and (chosen_document_id in ${gone} or superseded_by in ${gone}) returning id`),
    await run('field_extraction_failures', sql`delete from field_extraction_failures where ${own} and document_id in ${gone} returning id`),
    // an open suggestion read from that document could still be applied to the survivor; a decided one is history, and
    // gives up its key so a re-read for the restored IPO can suggest the same thing again
    await run('data_conflicts', sql`delete from data_conflicts where ${own} and resolved_at is null and document_id in ${gone} returning id`),
    await run('data_conflicts', sql`update data_conflicts set document_id = null, suggestion_key = null where ${own} and document_id in ${gone} returning id`),
  ];
  return released.filter((r) => r.count > 0);
}
