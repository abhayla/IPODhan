/**
 * D52 / OD-262: clear the Chittorgarh values already stored in document-only columns, so the offer
 * document refills them. The write doors stop new ones; this is the stored-row follow-up, and it uses
 * the same `isDocumentOnlyField` rule.
 *
 * Per value: the column is blanked, its provenance moves to `field_sources_retired`, and its plan row
 * is reopened. An admin-held or hidden row is left alone. A value this cannot clear safely (row-keyed
 * table, NOT NULL or unknown column) is listed, never guessed at.
 */
import { getTableColumns, sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import { isDocumentOnlyField } from './document-only-fields.js';
import { clearIpoColumnsForRereadAnswer } from './data-persister.js';
import type { RereadExecutor } from './reread-answer-clear.js';

export const DOCUMENT_ONLY_CLEAR_REASON = 'D52 / OD-262: Chittorgarh may only check a document-only field, not fill it';

/** One row per IPO, so `ipo_id` (or `id`) alone names the value. */
const ONE_ROW_TABLES = {
  ipos: schema.ipos,
  ipo_details: schema.ipoDetails,
  financial_data: schema.financialData,
  ipo_valuation: schema.ipoValuation,
} as const;

const fold = (name: string): string => name.replace(/_/g, '').toLowerCase();

export interface ClearableColumn {
  property: string;
  sqlColumn: string;
}

/** Pure: the column a provenance row names, or null when this repair must not touch it. */
export function clearableColumn(tableName: string, rowKey: string, fieldName: string): ClearableColumn | null {
  if (rowKey !== '' || !Object.prototype.hasOwnProperty.call(ONE_ROW_TABLES, tableName)) return null;
  const columns = getTableColumns(ONE_ROW_TABLES[tableName as keyof typeof ONE_ROW_TABLES]);
  const hit = Object.entries(columns).find(([property]) => fold(property) === fold(fieldName));
  if (!hit || hit[1].notNull) return null;
  return { property: hit[0], sqlColumn: hit[1].name };
}

export interface DocumentOnlyClearResult {
  /** `table.field` -> values blanked (or that would be). */
  cleared: Record<string, number>;
  /** slug -> the `table.field` values that go blank. */
  ipos: Record<string, string[]>;
  held: string[];
  notClearable: string[];
  alreadyEmpty: number;
  reopenedPlanRows: number;
  failed: string[];
}

const rowsOf = (r: unknown): Record<string, unknown>[] => (r as { rows: Record<string, unknown>[] }).rows;

export async function clearChittorgarhDocumentOnly(
  db: RereadExecutor,
  options: { apply: boolean; ipoIds?: readonly string[] }
): Promise<DocumentOnlyClearResult> {
  const result: DocumentOnlyClearResult = {
    cleared: {}, ipos: {}, held: [], notClearable: [], alreadyEmpty: 0, reopenedPlanRows: 0, failed: [],
  };
  const stored = rowsOf(
    await db.execute(sql`
      SELECT f.ipo_id::text AS ipo_id, i.slug, f.table_name, f.row_key, f.field_name
        FROM field_sources f JOIN ipos i ON i.id = f.ipo_id
       WHERE f.source = 'CHITTORGARH'
       ORDER BY i.slug, f.table_name, f.row_key, f.field_name`)
  ).filter(
    (r) =>
      isDocumentOnlyField(String(r.table_name), String(r.field_name)) &&
      (!options.ipoIds || options.ipoIds.includes(String(r.ipo_id)))
  );
  const byIpo = new Map<string, Record<string, unknown>[]>();
  for (const r of stored) byIpo.set(String(r.ipo_id), [...(byIpo.get(String(r.ipo_id)) ?? []), r]);

  for (const [ipoId, rows] of byIpo) {
    const slug = String(rows[0].slug);
    try {
      await db.transaction(async (tx) => {
        // The ipos row lock first: no other writer can change provenance under us.
        const ipoHold = (await lockAndReadFieldHolds(tx, [ipoId], 'ipos')).get(ipoId);
        if (!ipoHold) return;
        for (const row of rows) {
          const tableName = String(row.table_name);
          const fieldName = String(row.field_name);
          const id = `${tableName}.${fieldName}`;
          const column = clearableColumn(tableName, String(row.row_key), fieldName);
          if (!column) {
            result.notClearable.push(`${slug}:${id}`);
            continue;
          }
          const hold = tableName === 'ipos' ? ipoHold : (await lockAndReadFieldHolds(tx, [ipoId], protectionTableName(tableName, ''))).get(ipoId);
          if (!hold || hold.hidden || hold.protectedFields.has(column.property) || (tableName === 'ipos' && hold.writeBlocked)) {
            result.held.push(`${slug}:${id}`);
            continue;
          }
          // table and column names come only from the drizzle schema, never from the stored row's text.
          const key = tableName === 'ipos' ? sql`id` : sql`ipo_id`;
          const current = rowsOf(
            await tx.execute(sql`SELECT ${sql.identifier(column.sqlColumn)}::text AS v FROM ${sql.identifier(tableName)} WHERE ${key} = ${ipoId}::uuid`)
          )[0]?.v;
          if (current === null || current === undefined) {
            result.alreadyEmpty += 1;
            continue;
          }
          result.cleared[id] = (result.cleared[id] ?? 0) + 1;
          (result.ipos[slug] ??= []).push(id);
          if (!options.apply) continue;

          if (tableName === 'ipos') {
            await clearIpoColumnsForRereadAnswer(tx, ipoId, [column.property]);
          } else {
            await tx.execute(sql`UPDATE ${sql.identifier(tableName)} SET ${sql.identifier(column.sqlColumn)} = NULL WHERE ipo_id = ${ipoId}::uuid`);
          }
          await tx.execute(sql`
            WITH gone AS (
              DELETE FROM field_sources
               WHERE ipo_id = ${ipoId}::uuid AND table_name = ${tableName} AND row_key = '' AND field_name = ${fieldName}
                 AND source = 'CHITTORGARH'
              RETURNING *)
            INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
            SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${DOCUMENT_ONLY_CLEAR_REASON} FROM gone g`);
          const reopened = await tx.execute(sql`
            UPDATE ipo_field_plan
               SET state = 'PENDING', next_due_at = now(), reason_code = NULL, cause = ${DOCUMENT_ONLY_CLEAR_REASON}, updated_at = now()
             WHERE ipo_id = ${ipoId}::uuid AND table_name = ${tableName} AND row_key = ''
               AND field_name IN (${column.sqlColumn}, ${fieldName}) AND state <> 'PENDING'
            RETURNING id`);
          result.reopenedPlanRows += rowsOf(reopened).length;
        }
      });
    } catch (error) {
      const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
      result.failed.push(`${slug}: ${error instanceof Error ? error.message : String(error)}${cause ? ` [${cause.code} ${cause.message}]` : ''}`);
      delete result.ipos[slug];
    }
  }
  return result;
}
