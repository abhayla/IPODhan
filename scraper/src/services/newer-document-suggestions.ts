/**
 * §9.2 item 9 (follows from OD-102, OD-107, OD-63, OD-66): "When a document read after an admin
 * save supplies a different value for an admin-held field, the admin value stays; the document's
 * value is stored as a witness and listed in the admin queue (§9.4) as a suggestion with the
 * document and page. Nothing is overwritten."
 *
 * This is the walk's `onHeldFieldAnswers` seam for item 9 (the walk calls it after every read of a
 * held field). It INSERTS suggestion rows and nothing else: the field is written only when an admin
 * accepts one (`acceptCorrigendumSuggestion`, the OD-90 path, through `writeAdminFieldValue`).
 *
 * Which documents: every COMPLETED document of this IPO whose own receipt
 * (`document_field_receipts`, what THAT document printed for the field) holds a value, first READ
 * after the admin's save: requirement 8.4, "a document read after the save". The first read is the
 * oldest receipt the document has for ANY field (a re-read updates a receipt and keeps its
 * `created_at`), so a filing we held but had not read at the save is suggested, and a re-read of one
 * already read is not, even when a newer reader finds a field the first read missed. A value equal to
 * the admin value (same normalisation as the receipts, `normalizeReceiptValue`; for the registrar
 * also `sameRegistrarFirm`, one firm spelled two ways) is agreement, not a suggestion.
 *
 * The admin's save time is the ADMIN field_sources row's `updated_at` (the walk's witness refresh
 * never moves it); a hold with no ADMIN row falls back to the protection row's edit time.
 *
 * Item 25: one row per (document, table, row key, field), ever (`newerDocumentSuggestionKey`, the
 * unique `suggestion_key`, ON CONFLICT DO NOTHING). A dismissed one never returns for that
 * document; a different newer document is judged on its own receipt (OD-66).
 *
 * Page: the suggestion names the page the document's receipt keeps; a calculated value, a list row or a
 * read from before the page was kept records `page: null` with the reason. Independent of ENABLE_VERDICT_WRITER: with the flag off
 * the witness is not stored, but the suggestion (which carries the value and the document itself)
 * still is.
 */
import { sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { readAdminFieldVersion, protectionTableName } from '@ipodhan/shared/services/admin-field-write';
import { NEWER_DOCUMENT_ORIGIN, newerDocumentSuggestionKey } from '@ipodhan/shared/services/corrigendum-suggestions';
import { columnToCamelCase } from '@ipodhan/shared/utils/duplicate-ipo-merge';
import { sameRegistrarFirm } from '@ipodhan/shared/utils/registrar-matcher';
import { normalizeReceiptValue } from '../../config/plan-supersession-rule.mjs';
import logger from '../utils/logger.js';

type Db = {
  execute: (q: ReturnType<typeof sql>) => Promise<unknown>;
  insert: (...args: any[]) => any;
};

export interface NewerDocumentSuggestionResult {
  /** Newer documents whose receipt printed a value for the field. */
  newerDocuments: number;
  /** Of those, how many printed the admin value (no suggestion). */
  equal: number;
  inserted: number;
  /** An OPEN suggestion whose stored value was updated from the document's current receipt (#1300). */
  refreshed: number;
  /** Already suggested and nothing to change (open and unchanged, accepted or dismissed). */
  duplicates: number;
  ids: string[];
}

function rowsOf(r: unknown): Array<Record<string, unknown>> {
  const rows = (r as { rows?: unknown[] })?.rows ?? (Array.isArray(r) ? r : []);
  return rows as Array<Record<string, unknown>>;
}

export async function recordNewerDocumentSuggestions(
  db: Db,
  args: { ipoId: string; tableName: string; rowKey: string; fieldName: string }
): Promise<NewerDocumentSuggestionResult> {
  const field = columnToCamelCase(args.fieldName);
  const rowKey = args.rowKey ?? '';
  const result: NewerDocumentSuggestionResult = { newerDocuments: 0, equal: 0, inserted: 0, refreshed: 0, duplicates: 0, ids: [] };

  const docs = rowsOf(
    await db.execute(sql`
      WITH save AS (
        SELECT coalesce(
          (SELECT fs.updated_at FROM field_sources fs
            WHERE fs.ipo_id = ${args.ipoId}::uuid AND fs.table_name = ${args.tableName}
              AND fs.row_key = ${rowKey} AND fs.field_name = ${field} AND fs.source = 'ADMIN'),
          (SELECT max(coalesce(p.manually_edited_at, p.updated_at)) FROM field_protection_metadata p
            WHERE p.ipo_id = ${args.ipoId}::uuid AND p.table_name = ${protectionTableName(args.tableName, rowKey)}
              AND p.field_name = ${field} AND p.is_protected)
        ) AS at
      )
      SELECT d.id::text AS document_id, d.type::text AS document_type, d.title AS document_title,
             d.created_at::text AS first_seen_at, save.at::text AS saved_at, r.value, r.page
        FROM document_field_receipts r
        JOIN documents d ON d.id = r.document_id
        CROSS JOIN save
       WHERE d.ipo_id = ${args.ipoId}::uuid
         AND d.extraction_status = 'COMPLETED'
         AND r.table_name = ${args.tableName} AND r.row_key = ${rowKey} AND r.field_name = ${field}
         AND r.value IS NOT NULL
         AND save.at IS NOT NULL
         AND (SELECT min(m.created_at) FROM document_field_receipts m WHERE m.document_id = d.id) > save.at
       ORDER BY d.created_at, d.id`)
  );
  result.newerDocuments = docs.length;
  if (docs.length === 0) return result;

  const current = await readAdminFieldVersion(db as never, args.ipoId, args.tableName, field, rowKey ? { rowKey } : undefined);
  if (current === null) {
    // readAdminFieldVersion returns null when the table/field is unknown or the row cannot be
    // resolved (a row table whose row key no longer matches). Treating that as "admin value is
    // empty" would suggest every newer document's value as a correction, even one that agrees
    // with the (unreadable) admin value. Skip instead — no suggestion is inserted.
    logger.warn(
      { ipoId: args.ipoId, tableName: args.tableName, fieldName: field, rowKey },
      'newer-document-suggestions: could not read the admin current value — skipping, no suggestion inserted'
    );
    return result;
  }
  const adminValue = normalizeReceiptValue(current.currentValue ?? null);
  const isRegistrar = args.tableName === 'ipos' && field === 'registrar';

  for (const d of docs) {
    const documentValue = String(d.value);
    if (documentValue === adminValue || (isRegistrar && sameRegistrarFirm(documentValue, adminValue))) {
      result.equal++;
      continue;
    }
    const documentId = String(d.document_id);
    const rows = await db
      .insert(schema.dataConflicts)
      .values({
        ipoId: args.ipoId,
        tableName: args.tableName,
        rowKey,
        fieldName: field,
        source1: 'ADMIN',
        value1: adminValue,
        // The document label every filing writes under (filing-persister SOURCE ENUM NOTE).
        source2: 'DRHP',
        value2: documentValue,
        severity: 'WARNING',
        resolutionReason: null,
        documentId,
        suggestionKey: newerDocumentSuggestionKey(documentId, args.tableName, rowKey, field),
        evidence: {
          origin: NEWER_DOCUMENT_ORIGIN,
          documentType: d.document_type,
          documentTitle: d.document_title,
          documentFirstSeenAt: d.first_seen_at,
          adminSavedAt: d.saved_at,
          page: d.page ?? null,
          ...(d.page == null ? { pageUnknownReason: 'no page is recorded for this value' } : {}),
        },
      })
      // #1300: a suggestion still OPEN follows what its document prints now. The key has no value in it
      // (item 25), so a re-extraction that prints another value would otherwise leave the old value on the
      // row and an accept would write it. A decided row (resolved_at set) is final and never touched; an
      // unchanged re-read touches nothing, so detected_at (which the item 16 alert scan reads) does not move.
      .onConflictDoUpdate({
        target: schema.dataConflicts.suggestionKey,
        set: { value1: adminValue, value2: documentValue, detectedAt: sql`now()` },
        setWhere: sql`${schema.dataConflicts.resolvedAt} IS NULL AND (${schema.dataConflicts.value2} IS DISTINCT FROM ${documentValue} OR ${schema.dataConflicts.value1} IS DISTINCT FROM ${adminValue})`,
      })
      .returning({ id: schema.dataConflicts.id, inserted: sql<boolean>`(xmax = 0)` });
    if (rows.length > 0 && rows[0].inserted) {
      result.inserted++;
      result.ids.push(rows[0].id);
    } else if (rows.length > 0) {
      result.refreshed++;
      result.ids.push(rows[0].id);
    } else {
      result.duplicates++;
    }
  }
  return result;
}


/**
 * The same suggestions, raised by the document's own save. The walk's held-field read only happens while
 * the field's plan row is claimable: a row an exchange filled, a settled one, or a field with no plan row
 * is never asked again, so a newer document would disagree silently (requirement 8.4). Runs after the
 * COMPLETED write commits; the unique suggestion key makes the walk's later run a no-op.
 */
export async function recordSuggestionsForDocumentRead(
  db: Db,
  ipoId: string,
  receipt: ReadonlyArray<{ tableName: string; rowKey: string; fieldName: string }>
): Promise<number> {
  if (receipt.length === 0) return 0;
  const held = new Set(
    rowsOf(
      await db.execute(sql`
        SELECT table_name, field_name FROM field_protection_metadata
         WHERE ipo_id = ${ipoId}::uuid AND is_protected`)
    ).map((r) => `${String(r.table_name)}|${String(r.field_name)}`)
  );
  let inserted = 0;
  const done = new Set<string>();
  for (const f of receipt) {
    const key = `${protectionTableName(f.tableName, f.rowKey ?? '')}|${columnToCamelCase(f.fieldName)}`;
    if (!held.has(key) || done.has(key)) continue;
    done.add(key);
    inserted += (await recordNewerDocumentSuggestions(db, { ipoId, tableName: f.tableName, rowKey: f.rowKey ?? '', fieldName: f.fieldName })).inserted;
  }
  return inserted;
}
