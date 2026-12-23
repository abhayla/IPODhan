/**
 * The final offer document (RHP, prospectus) replaces the draft's tables. A table it could not read
 * is held blank rather than left showing the draft's rows, and a draft read again afterwards writes
 * nothing over it. Spec basis: §1 document type order (OD-30), OD-156.
 */
import type { TableReceipt } from './financial-document-rank.js';

const FINAL_TYPES: ReadonlySet<string> = new Set(['RHP', 'PROSPECTUS']);

export const isFinalDocumentType = (docType: string): boolean => FINAL_TYPES.has(docType);

/** A final document's record shows it printed something in these receipts. */
export const printedByFinalDocument = (receipts: readonly TableReceipt[]): boolean =>
  receipts.some((r) => isFinalDocumentType(r.document.docType));

export type ListTableAction = 'write' | 'skip-draft' | 'clear-draft' | 'leave';

export function decideListTable(input: {
  docType: string;
  rowsRead: number;
  /** The extractor looked for this table in this document. */
  attempted: boolean;
  finalDocumentRead: boolean;
  /** Undefined when the records cannot be read: nothing is removed on a guess. */
  finalPrintedTable: boolean | undefined;
}): ListTableAction {
  if (input.docType === 'DRHP' && input.finalDocumentRead) return 'skip-draft';
  if (input.rowsRead > 0) return 'write';
  if (isFinalDocumentType(input.docType) && input.attempted && input.finalPrintedTable === false) return 'clear-draft';
  return 'leave';
}
