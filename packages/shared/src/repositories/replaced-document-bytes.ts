/**
 * A file replaced at its address (new bytes, same URL). The ROE and RoNW the old bytes printed prove
 * nothing about the new ones, so their receipts go - but only when the new file will be read: a newer
 * document changes a value only once it is read (OD-30, OD-66, OD-90). It will be read when it is
 * pending, in progress or failed, or when a finished read of a current IPO is queued again here (OD-33).
 * It will not for an older IPO (D177), a status an admin holds, a row parked for manual review, or a
 * finished read that this caller does not queue: there the older figure stays.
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
  caller: { statusHeld: boolean; queuesFinishedRead: boolean },
  now: Date = new Date()
): Promise<{ extractionStatus?: 'PENDING'; extractionError?: null; retryCount?: number }> {
  if (!stored.sha256 || stored.sha256.trim() === incomingSha) return {};
  const finished = stored.extractionStatus === 'COMPLETED';
  if (caller.statusHeld || stored.extractionStatus === 'MANUAL_REVIEW' || (finished && !caller.queuesFinishedRead)) return {};
  const [ipo] = await tx.select({ status: ipos.status, closeDate: ipos.closeDate }).from(ipos).where(eq(ipos.id, stored.ipoId));
  if (!ipo || !inRereadWindow(ipo, now)) return {};
  // The stored row and any identical copy of the type: a copy with other bytes still vouches for its own.
  await tx.execute(sql`
    DELETE FROM document_field_receipts
    WHERE table_name = 'financial_statements' AND field_name IN ('roe', 'ronw')
      AND document_id IN (
        SELECT id FROM documents
         WHERE ipo_id = ${stored.ipoId}::uuid AND type::text = ${stored.type}
           AND (id = ${stored.id}::uuid OR sha256 = ${stored.sha256}))
  `);
  return finished ? { extractionStatus: 'PENDING', extractionError: null, retryCount: 0 } : {};
}
