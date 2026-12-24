/** What `utils/final-figures` decides on, read in one place for the web pages, the APIs and the dry run. */
import { sql } from 'drizzle-orm';
import type { FigureEvidence, FigureReceipt } from '../utils/final-figures';
import { CHITTORGARH_FILL_METHOD } from '../utils/chittorgarh-fill';

interface SqlExecutor {
  execute(query: ReturnType<typeof sql>): Promise<unknown>;
}

const rowsOf = (r: unknown): Record<string, unknown>[] => (r as { rows: Record<string, unknown>[] }).rows;

/** One entry per id asked for, in four queries. */
export async function loadFigureEvidenceFor(db: SqlExecutor, ipoIds: readonly string[]): Promise<Map<string, FigureEvidence>> {
  type Loaded = { documentTypes: string[]; receipts: FigureReceipt[]; adminHeld: Set<string>; checkedFills: Omit<FigureReceipt, 'docType'>[] };
  const out = new Map<string, Loaded>(
    ipoIds.map((id) => [id, { documentTypes: [], receipts: [], adminHeld: new Set<string>(), checkedFills: [] }])
  );
  if (ipoIds.length === 0) return out;
  const ids = sql.join(ipoIds.map((id) => sql`${id}::uuid`), sql`, `);
  for (const d of rowsOf(
    await db.execute(sql`SELECT DISTINCT ipo_id::text AS ipo_id, type::text AS type FROM documents WHERE ipo_id IN (${ids}) AND is_active IS NOT FALSE`)
  )) {
    out.get(String(d.ipo_id))?.documentTypes.push(String(d.type));
  }
  for (const r of rowsOf(
    await db.execute(sql`
      SELECT d.ipo_id::text AS ipo_id, r.table_name, r.row_key, r.field_name, r.value, d.type::text AS doc_type
        FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
       WHERE d.ipo_id IN (${ids}) AND d.is_active IS NOT FALSE
         AND r.table_name IN ('financial_statements', 'financial_data') AND r.value IS NOT NULL`)
  )) {
    out.get(String(r.ipo_id))?.receipts.push({
      tableName: String(r.table_name),
      rowKey: String(r.row_key ?? ''),
      fieldName: String(r.field_name),
      value: String(r.value),
      docType: String(r.doc_type),
    });
  }
  for (const h of rowsOf(
    await db.execute(sql`
      SELECT ipo_id::text AS ipo_id, table_name, field_name FROM field_protection_metadata
       WHERE ipo_id IN (${ids}) AND is_protected AND table_name IN ('financial_statements', 'financial_data')`)
  )) {
    out.get(String(h.ipo_id))?.adminHeld.add(`${h.table_name}.${h.field_name}`);
  }
  for (const f of rowsOf(
    await db.execute(sql`
      SELECT ipo_id::text AS ipo_id, table_name, row_key, field_name, data_lineage->>'value' AS value FROM field_sources
       WHERE ipo_id IN (${ids}) AND source = 'CHITTORGARH' AND data_lineage->>'method' = ${CHITTORGARH_FILL_METHOD}
         AND table_name IN ('financial_statements', 'financial_data')`)
  )) {
    out.get(String(f.ipo_id))?.checkedFills.push({
      tableName: String(f.table_name),
      rowKey: String(f.row_key ?? ''),
      fieldName: String(f.field_name),
      value: String(f.value),
    });
  }
  return out;
}

export async function loadFigureEvidence(db: SqlExecutor, ipoId: string): Promise<FigureEvidence> {
  return (await loadFigureEvidenceFor(db, [ipoId])).get(ipoId)!;
}
