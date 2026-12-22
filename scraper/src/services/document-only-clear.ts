/**
 * D52 / OD-262: clear the Chittorgarh values already stored in document-only columns, so the offer
 * document refills them. The write doors stop new ones; this is the stored-row follow-up, and it uses
 * the same `isDocumentOnlyField` rule.
 *
 * Per value: the column is blanked, its provenance moves to `field_sources_retired`, and its plan row
 * is reopened. A value a document also gave is kept. An admin-held, hidden or scraper-locked IPO is
 * left alone. A value this cannot clear safely (row-keyed table, NOT NULL or unknown column) is listed,
 * never guessed at. Every cleared value is reported as refilled by a document or left blank, with why.
 */
import { getTableColumns, sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import { isDocumentOnlyField } from './document-only-fields.js';
import { normalizeReceiptValue } from '../../config/plan-supersession-rule.mjs';
import { predictRefill, type RefillPrediction } from './document-only-refill.js';
import { istDateIso } from '../scheduler/due-step-cycle.js';
import { clearIpoColumnsForRereadAnswer } from './data-persister.js';
import type { RereadExecutor } from './reread-answer-clear.js';

export const DOCUMENT_ONLY_CLEAR_REASON = 'D52 / OD-262: Chittorgarh may only check a document-only field, not fill it';

/** One row per IPO, so `ipo_id` (or `id`) alone names the value. */
const ONE_ROW_TABLES = {
  ipos: schema.ipos,
  ipo_details: schema.ipoDetails,
  financial_data: schema.financialData,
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

/** The ratio columns of financial_data: the dry run names each one a current IPO would lose. */
export const RATIO_FIELDS: ReadonlySet<string> = new Set(
  [
    'roe', 'ronw', 'debtToEquity', 'eps', 'preIpoEps', 'postIpoEps', 'peRatio', 'currentRatio', 'quickRatio',
    'inventoryTurnover', 'promoterHoldingPreIssue', 'promoterHoldingPostIssue',
  ].map((f) => `financial_data.${f}`)
);

/** Upcoming, open, or closed within the last 30 days (IST dates). */
export function isCurrentIpo(status: string, closeDate: string | null, todayIso: string): boolean {
  if (status === 'UPCOMING' || status === 'OPEN') return true;
  if (!closeDate) return false;
  const since = new Date(`${todayIso}T00:00:00Z`);
  since.setUTCDate(since.getUTCDate() - 30);
  return closeDate >= since.toISOString().slice(0, 10);
}

export interface ClearedValue extends RefillPrediction {
  slug: string;
  status: string;
  current: boolean;
  field: string;
}

export interface DocumentOnlyClearResult {
  /** `table.field` -> values blanked (or that would be). */
  cleared: Record<string, number>;
  /** slug -> the `table.field` values that go blank. */
  ipos: Record<string, string[]>;
  /** `slug:table.field (which document)` — kept, because a document gave the same value. */
  kept: string[];
  outcomes: ClearedValue[];
  held: string[];
  notClearable: string[];
  alreadyEmpty: number;
  reopenedPlanRows: number;
  failed: string[];
}

const rowsOf = (r: unknown): Record<string, unknown>[] => (r as { rows: Record<string, unknown>[] }).rows;

/** Which document also gave this value, or null. A receipt of an inactive document does not count. */
async function documentThatGave(
  tx: RereadExecutor,
  ipoId: string,
  tableName: string,
  column: ClearableColumn,
  value: unknown
): Promise<string | null> {
  const same = (other: unknown) => normalizeReceiptValue(other) === normalizeReceiptValue(value);
  const names = sql`(${column.property}, ${column.sqlColumn})`;
  const receipts = rowsOf(
    await tx.execute(sql`
      SELECT d.type::text AS doc_type, r.value FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
       WHERE d.ipo_id = ${ipoId}::uuid AND d.is_active IS NOT FALSE AND r.table_name = ${tableName}
         AND r.row_key = '' AND r.field_name IN ${names} AND r.value IS NOT NULL
       ORDER BY 1`)
  );
  const receipt = receipts.find((r) => same(r.value));
  if (receipt) return String(receipt.doc_type);

  const provenance = rowsOf(
    await tx.execute(sql`
      SELECT previous_source::text AS previous_source, previous_value, witnesses FROM field_sources
       WHERE ipo_id = ${ipoId}::uuid AND table_name = ${tableName} AND row_key = '' AND field_name IN ${names}`)
  )[0];
  const witnesses = Array.isArray(provenance?.witnesses) ? (provenance.witnesses as { source?: unknown; value?: unknown }[]) : [];
  // The walk files a document's answer as DOC (the manifest code); older writers as DRHP.
  if (witnesses.some((w) => (w.source === 'DOC' || w.source === 'DRHP') && same(w.value))) return 'document witness';
  if (provenance?.previous_source === 'DRHP' && same(provenance.previous_value)) return 'previous DRHP value';

  const conflicts = rowsOf(
    await tx.execute(sql`
      SELECT source1::text AS source1, value1, source2::text AS source2, value2 FROM data_conflicts
       WHERE ipo_id = ${ipoId}::uuid AND table_name = ${tableName} AND row_key = '' AND field_name IN ${names}`)
  );
  const inConflict = conflicts.some((c) => (c.source1 === 'DRHP' && same(c.value1)) || (c.source2 === 'DRHP' && same(c.value2)));
  return inConflict ? 'DRHP conflict record' : null;
}

export async function clearChittorgarhDocumentOnly(
  db: RereadExecutor,
  options: { apply: boolean; ipoIds?: readonly string[] }
): Promise<DocumentOnlyClearResult> {
  const result: DocumentOnlyClearResult = {
    cleared: {}, ipos: {}, kept: [], outcomes: [], held: [], notClearable: [], alreadyEmpty: 0, reopenedPlanRows: 0, failed: [],
  };
  const today = istDateIso(new Date());
  const stored = rowsOf(
    await db.execute(sql`
      SELECT f.ipo_id::text AS ipo_id, i.slug, i.status::text AS status, i.close_date::text AS close_date,
             f.table_name, f.row_key, f.field_name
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
    // Counted into the result only once this IPO's transaction has committed.
    const done = {
      cleared: [] as { tableName: string; column: ClearableColumn }[],
      kept: [] as string[],
      held: [] as string[],
      notClearable: [] as string[],
      alreadyEmpty: 0,
      reopened: 0,
    };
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
            done.notClearable.push(`${slug}:${id}`);
            continue;
          }
          const hold = tableName === 'ipos' ? ipoHold : (await lockAndReadFieldHolds(tx, [ipoId], protectionTableName(tableName, ''))).get(ipoId);
          // The scraper lock is set on the IPO, and covers its child tables too.
          if (!hold || hold.hidden || hold.protectedFields.has(column.property) || ipoHold.writeBlocked) {
            done.held.push(`${slug}:${id}`);
            continue;
          }
          // table and column names come only from the drizzle schema, never from the stored row's text.
          const key = tableName === 'ipos' ? sql`id` : sql`ipo_id`;
          const current = rowsOf(
            await tx.execute(sql`SELECT to_jsonb(${sql.identifier(column.sqlColumn)}) AS v FROM ${sql.identifier(tableName)} WHERE ${key} = ${ipoId}::uuid`)
          )[0]?.v;
          if (current === null || current === undefined) {
            done.alreadyEmpty += 1;
            continue;
          }
          const gave = await documentThatGave(tx, ipoId, tableName, column, current);
          if (gave) {
            done.kept.push(`${slug}:${id} (${gave})`);
            continue;
          }
          done.cleared.push({ tableName, column });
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
          done.reopened += rowsOf(reopened).length;
        }
      });
    } catch (error) {
      const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
      result.failed.push(`${slug}: ${error instanceof Error ? error.message : String(error)}${cause ? ` [${cause.code} ${cause.message}]` : ''}`);
      continue;
    }
    result.kept.push(...done.kept);
    result.held.push(...done.held);
    result.notClearable.push(...done.notClearable);
    result.alreadyEmpty += done.alreadyEmpty;
    result.reopenedPlanRows += done.reopened;
    const status = String(rows[0].status);
    const current = isCurrentIpo(status, (rows[0].close_date as string | null) ?? null, today);
    for (const { tableName, column } of done.cleared) {
      const field = `${tableName}.${column.property}`;
      result.cleared[field] = (result.cleared[field] ?? 0) + 1;
      (result.ipos[slug] ??= []).push(field);
      let prediction: RefillPrediction;
      try {
        prediction = await predictRefill(db, { ipoId, tableName, ...column });
      } catch (error) {
        prediction = { refill: false, detail: `not predicted: ${error instanceof Error ? error.message : String(error)}` };
      }
      result.outcomes.push({ slug, status, current, field, ...prediction });
    }
  }
  return result;
}
