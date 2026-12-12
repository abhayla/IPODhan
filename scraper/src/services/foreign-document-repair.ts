/**
 * Repair of rows already written from another IPO's document (OD-177; class
 * `document-of-another-ipo-read-onto-this-ipo`).
 *
 * The guard in `persistFilingExtraction` stops NEW reads. A document read before the guard left
 * three things behind on the wrong IPO: the values it wrote, its receipts (which the field plan
 * walk still trusts) and the document row itself. This module finds such documents with the same
 * rule the guard uses and, for each, in ONE transaction:
 *   1. clears every `ipos` / `ipo_details` value whose provenance names the document, the way a
 *      re-read refusal clears a value (reread-answer-clear.ts): reason row, provenance retired to
 *      field_sources_retired, the plan row reopened so the next source is asked;
 *   2. deletes the document's receipts;
 *   3. marks the document inactive, so no reader chooses it again.
 * An admin-held value, a hidden row and a scraper-locked row are kept, as everywhere else.
 * A value the persister does not write one-to-one (not in FILING_CLEARABLE_COLUMNS) is reported,
 * never cleared. Child tables (peers, valuation, financial statements) are not touched.
 */
import { sql } from 'drizzle-orm';
import { lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import { clearIpoColumnsForRereadAnswer } from './data-persister.js';
import { FILING_CLEARABLE_COLUMNS } from './filing-clearable-columns.js';
import { otherIpoOwningDocument, type GuardIpo, type OtherIpoOwner } from './document-other-ipo-guard.js';
import type { RereadExecutor } from './reread-answer-clear.js';

export const FOREIGN_DOCUMENT_RULE_ID = 'FAILED_VALIDATION';

export interface ForeignDocument {
  documentId: string;
  docType: string;
  sha256: string | null;
  ipo: GuardIpo;
  owner: OtherIpoOwner;
}

export interface ForeignDocumentRepairResult {
  documentId: string;
  cleared: string[];
  /** Kept: admin hold, hidden row or scraper lock. */
  held: string[];
  /** Provenance names the document but the column is not one the persister writes one-to-one. */
  notClearable: string[];
  /** Provenance names the document and the column is already empty. */
  alreadyEmpty: string[];
  receiptsDeleted: number;
  deactivated: boolean;
  reopenedPlanRows: number;
}

type Row = Record<string, unknown>;
const rowsOf = (res: { rows: unknown[] }): Row[] => res.rows as Row[];
const text = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v));

/** Every active document whose own receipt prints a CIN that is another IPO's (the guard's rule). */
export async function findForeignDocuments(db: RereadExecutor): Promise<ForeignDocument[]> {
  const candidates = rowsOf(
    await db.execute(sql`
      SELECT d.id AS document_id, d.type::text AS doc_type, d.sha256, r.value AS printed_cin,
             i.id AS ipo_id, i.cin, i.slug, i.company_name, to_char(i.open_date, 'YYYY-MM-DD') AS open_date
        FROM document_field_receipts r
        JOIN documents d ON d.id = r.document_id
        JOIN ipos i ON i.id = d.ipo_id
       WHERE r.table_name = 'ipos' AND r.row_key = '' AND r.field_name = 'cin' AND r.value IS NOT NULL
         AND d.is_active
       ORDER BY i.slug, d.id`)
  );
  const findByCin = async (cin: string): Promise<GuardIpo[]> =>
    rowsOf(
      await db.execute(sql`
        SELECT id, cin, slug, company_name, to_char(open_date, 'YYYY-MM-DD') AS open_date
          FROM ipos WHERE upper(regexp_replace(cin, '\s+', '', 'g')) = ${cin}`)
    ).map((h) => ({ id: String(h.id), cin: text(h.cin), slug: text(h.slug), companyName: text(h.company_name), openDate: text(h.open_date) }));

  const found: ForeignDocument[] = [];
  for (const c of candidates) {
    const ipo: GuardIpo = { id: String(c.ipo_id), cin: text(c.cin), slug: text(c.slug), companyName: text(c.company_name), openDate: text(c.open_date) };
    const owner = await otherIpoOwningDocument(ipo, text(c.printed_cin), findByCin);
    if (owner) found.push({ documentId: String(c.document_id), docType: String(c.doc_type), sha256: text(c.sha256), ipo, owner });
  }
  return found;
}

/** Repair one foreign document. `apply: false` reads the same rows and writes nothing. */
export async function repairForeignDocument(
  db: RereadExecutor,
  doc: ForeignDocument,
  options: { apply: boolean }
): Promise<ForeignDocumentRepairResult> {
  const result: ForeignDocumentRepairResult = {
    documentId: doc.documentId, cleared: [], held: [], notClearable: [], alreadyEmpty: [], receiptsDeleted: 0, deactivated: false, reopenedPlanRows: 0,
  };
  const cause =
    `OD-177: ${doc.docType} document ${doc.documentId} prints CIN ${doc.owner.cin}, which is ` +
    `${doc.owner.companyName ?? doc.owner.slug ?? doc.owner.id}; the value it wrote on this IPO is cleared and the next source is asked.`;

  await db.transaction(async (tx) => {
    const written = rowsOf(
      await tx.execute(sql`
        SELECT table_name, field_name FROM field_sources
         WHERE ipo_id = ${doc.ipo.id}::uuid AND row_key = '' AND data_lineage->>'documentId' = ${doc.documentId}
         ORDER BY table_name, field_name`)
    );
    for (const w of written) {
      const tableName = String(w.table_name);
      const column = String(w.field_name);
      const id = `${tableName}.${column}`;
      const f = FILING_CLEARABLE_COLUMNS.find((c) => c.tableName === tableName && c.column === column);
      if (!f || (f.tableName !== 'ipos' && f.tableName !== 'ipo_details')) {
        result.notClearable.push(id);
        continue;
      }
      const hold = (await lockAndReadFieldHolds(tx, [doc.ipo.id], protectionTableName(f.tableName, ''))).get(doc.ipo.id);
      if (!hold || hold.hidden || hold.protectedFields.has(f.column) || (f.tableName === 'ipos' && hold.writeBlocked)) {
        result.held.push(id);
        continue;
      }
      const current = rowsOf(
        await tx.execute(
          f.tableName === 'ipos'
            ? sql`SELECT ${sql.identifier(f.sqlColumn)}::text AS v FROM ipos WHERE id = ${doc.ipo.id}::uuid`
            : sql`SELECT ${sql.identifier(f.sqlColumn)}::text AS v FROM ipo_details WHERE ipo_id = ${doc.ipo.id}::uuid`
        )
      )[0]?.v;
      if (current == null) {
        result.alreadyEmpty.push(id);
        continue;
      }
      result.cleared.push(id);
      if (!options.apply) continue;

      if (f.tableName === 'ipos') {
        await clearIpoColumnsForRereadAnswer(tx, doc.ipo.id, [f.column]);
      } else {
        // sqlColumn comes only from FILING_CLEARABLE_COLUMNS (a constant), never from input.
        await tx.execute(sql`
          UPDATE ipo_details SET ${sql.identifier(f.sqlColumn)} = NULL, updated_at = now()
           WHERE ipo_id = ${doc.ipo.id}::uuid`);
      }
      await tx.execute(sql`
        INSERT INTO field_extraction_failures
          (ipo_id, table_name, field_name, row_key, document_id, document_sha256, rule_id, rank_attempted, extracted_value, cause)
        VALUES (${doc.ipo.id}::uuid, ${f.tableName}, ${f.column}, '', ${doc.documentId}::uuid, ${doc.sha256},
                ${FOREIGN_DOCUMENT_RULE_ID}, 'DRHP', ${String(current).slice(0, 2000)}, ${cause})`);
      await tx.execute(sql`
        WITH gone AS (
          DELETE FROM field_sources
           WHERE ipo_id = ${doc.ipo.id}::uuid AND table_name = ${f.tableName} AND row_key = '' AND field_name = ${f.column}
          RETURNING *)
        INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
        SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${cause} FROM gone g`);
      const reopened = await tx.execute(sql`
        UPDATE ipo_field_plan
           SET state = 'PENDING', next_due_at = now(), reason_code = NULL, cause = ${cause}, updated_at = now()
         WHERE ipo_id = ${doc.ipo.id}::uuid AND table_name = ${f.tableName} AND row_key = ''
           AND field_name = ${f.sqlColumn} AND state = 'SUPPLIED'
        RETURNING id`);
      result.reopenedPlanRows += reopened.rows.length;
    }

    const receipts = rowsOf(await tx.execute(sql`SELECT count(*)::int AS n FROM document_field_receipts WHERE document_id = ${doc.documentId}::uuid`))[0];
    result.receiptsDeleted = Number(receipts?.n ?? 0);
    result.deactivated = true;
    if (!options.apply) return;
    await tx.execute(sql`DELETE FROM document_field_receipts WHERE document_id = ${doc.documentId}::uuid`);
    await tx.execute(sql`UPDATE documents SET is_active = false, updated_at = now() WHERE id = ${doc.documentId}::uuid`);
  });
  return result;
}
