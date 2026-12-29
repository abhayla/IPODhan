/**
 * When a read that did not pass must take a ROE or RoNW proof away (the page shows a stored return only
 * beside a receipt of a passed read, and keeps it through a plain failure).
 */
import { sql } from 'drizzle-orm';

type Executor = { execute: (q: any) => Promise<any> };
export interface ReturnReceipt {
  tableName: string;
  rowKey: string | null;
  fieldName: string | null;
  value?: string | null;
}

const isReturn = (r: ReturnReceipt) => r.tableName === 'financial_statements' && (r.fieldName === null || r.fieldName === 'roe' || r.fieldName === 'ronw');

/** The returns of a refused list; a refusal of a whole row covers both returns. */
export const refusedReturns = (refused: ReadonlyArray<ReturnReceipt>): ReturnReceipt[] =>
  refused.filter(isReturn).flatMap((r) => (r.fieldName === null ? [{ ...r, fieldName: 'roe' }, { ...r, fieldName: 'ronw' }] : [r]));

/** The returns a whole read printed, filed without reopening any plan row. */
export async function writeReturnReceipts(tx: Executor, documentId: string, fields: ReadonlyArray<ReturnReceipt>): Promise<void> {
  for (const f of fields.filter((r) => isReturn(r) && r.fieldName !== null)) {
    await tx.execute(sql`
      INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
      VALUES (${documentId}::uuid, ${f.tableName}, ${f.rowKey ?? ''}, ${f.fieldName}, ${f.value ?? null})
      ON CONFLICT (document_id, table_name, row_key, field_name) DO UPDATE SET value = EXCLUDED.value
    `);
  }
}

/**
 * Run before the status of an unpassed read is written, while the stored error is still the old one.
 * A file refused as another IPO's printed nothing about this one, whatever later failure overwrites
 * the refusal text.
 */
export async function dropForeignReturns(db: Executor, documentId: string, error: string | null | undefined): Promise<void> {
  const another = '%document_belongs_to_another_ipo%';
  await db.execute(sql`
    DELETE FROM document_field_receipts
    WHERE table_name = 'financial_statements' AND field_name IN ('roe', 'ronw')
      AND document_id IN (
        SELECT d.id FROM documents d JOIN documents r ON r.ipo_id = d.ipo_id AND r.type = d.type
         WHERE r.id = ${documentId}::uuid AND (d.id = r.id OR d.sha256 = r.sha256)
           AND (${error ?? ''} LIKE ${another} OR r.extraction_error LIKE ${another}))
  `);
}
