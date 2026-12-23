/**
 * The final offer document (RHP, prospectus) replaces the draft's tables. A table it could not read
 * is held blank rather than left showing the draft's rows, and a draft read again afterwards writes
 * nothing over it. Spec basis: §1 document type order (OD-30), OD-156.
 */
import type { TableReceipt } from './financial-document-rank.js';

const FINAL_TYPES: ReadonlySet<string> = new Set(['RHP', 'PROSPECTUS']);

export const isFinalDocumentType = (docType: string): boolean => FINAL_TYPES.has(docType);

/**
 * The draft, and no other document, is on record as printing these. A price band advert or a
 * prospectus may have written what the draft also printed, so any other record keeps the rows, and
 * so does no record at all.
 */
export const printedOnlyByDraft = (receipts: readonly TableReceipt[]): boolean =>
  receipts.length > 0 && receipts.every((r) => r.document.docType === 'DRHP');

export type ListTableAction = 'write' | 'skip-draft' | 'clear-draft' | 'leave';

export function decideListTable(input: {
  docType: string;
  rowsRead: number;
  /** The extractor looked for this table in this document. */
  attempted: boolean;
  finalDocumentRead: boolean;
  /** Undefined when the records cannot be read: nothing is removed on a guess. */
  onlyDraftPrintedTable: boolean | undefined;
}): ListTableAction {
  if (input.docType === 'DRHP' && input.finalDocumentRead) return 'skip-draft';
  if (input.rowsRead > 0) return 'write';
  if (isFinalDocumentType(input.docType) && input.attempted && input.onlyDraftPrintedTable === true) return 'clear-draft';
  return 'leave';
}
