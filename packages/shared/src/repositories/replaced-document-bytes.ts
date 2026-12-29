/**
 * A file replaced at its address (new bytes, same URL). The ROE and RoNW the old bytes printed prove
 * nothing about the new ones, so their receipts go, whatever the document's status is. A finished read
 * of a current IPO is also queued again, because new bytes are read again (OD-33); an older IPO is not
 * (D177).
 */
import { eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ipos } from '../db/schema';
import type * as schema from '../db/schema';
import { inRereadWindow } from '../utils/reread-window';

export interface StoredDocumentBytes {
  id: string;
  ipoId: string;
  type: string;
  sha256: string | null;
  extractionStatus: string | null;
}

/** Returns the patch that queues the document again, empty when it is not to be queued. */
export async function dropReturnsOfReplacedFile(
  tx: NodePgDatabase<typeof schema>,
  stored: StoredDocumentBytes,
  incomingSha: string,
  now: Date = new Date()
): Promise<{ extractionStatus?: 'PENDING'; extractionError?: null; retryCount?: number }> {
  if (!stored.sha256 || stored.sha256.trim() === incomingSha) return {};
  // The stored row and any identical copy of the type: a copy with other bytes still vouches for its own.
  await tx.execute(sql`
    DELETE FROM document_field_receipts
    WHERE table_name = 'financial_statements' AND field_name IN ('roe', 'ronw')
      AND document_id IN (
        SELECT id FROM documents
         WHERE ipo_id = ${stored.ipoId}::uuid AND type::text = ${stored.type}
           AND (id = ${stored.id}::uuid OR sha256 = ${stored.sha256}))
  `);
  if (stored.extractionStatus !== 'COMPLETED') return {};
  const [ipo] = await tx.select({ status: ipos.status, closeDate: ipos.closeDate }).from(ipos).where(eq(ipos.id, stored.ipoId));
  if (!ipo || !inRereadWindow(ipo, now)) return {};
  return { extractionStatus: 'PENDING', extractionError: null, retryCount: 0 };
}
