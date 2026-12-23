/** What `utils/final-figures` decides on, read in one place for the web pages, the APIs and the dry run. */
import { sql } from 'drizzle-orm';
import type { FigureEvidence } from '../utils/final-figures';

interface SqlExecutor {
  execute(query: ReturnType<typeof sql>): Promise<unknown>;
}

const rowsOf = (r: unknown): Record<string, unknown>[] => (r as { rows: Record<string, unknown>[] }).rows;

export async function loadFigureEvidence(db: SqlExecutor, ipoId: string): Promise<FigureEvidence> {
  const documents = rowsOf(
    await db.execute(sql`SELECT DISTINCT type::text AS type FROM documents WHERE ipo_id = ${ipoId}::uuid AND is_active IS NOT FALSE`)
  );
  const receipts = rowsOf(
    await db.execute(sql`
      SELECT r.table_name, r.row_key, r.field_name, r.value, d.type::text AS doc_type
        FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
       WHERE d.ipo_id = ${ipoId}::uuid AND d.is_active IS NOT FALSE
         AND r.table_name IN ('financial_statements', 'financial_data') AND r.value IS NOT NULL`)
  );
  const held = rowsOf(
    await db.execute(sql`
      SELECT table_name, field_name FROM field_protection_metadata
       WHERE ipo_id = ${ipoId}::uuid AND is_protected
         AND table_name IN ('financial_statements', 'financial_data')`)
  );
  return {
    documentTypes: documents.map((d) => String(d.type)),
    receipts: receipts.map((r) => ({
      tableName: String(r.table_name),
      rowKey: String(r.row_key ?? ''),
      fieldName: String(r.field_name),
      value: r.value === null ? null : String(r.value),
      docType: String(r.doc_type),
    })),
    adminHeld: new Set(held.map((h) => `${h.table_name}.${h.field_name}`)),
  };
}
