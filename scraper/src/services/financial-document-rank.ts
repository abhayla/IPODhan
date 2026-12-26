/**
 * Which offer document a stored financial figure belongs to, and whether this document may replace
 * it. A draft never overwrites a later document's figure (spec §1 document type order, OD-30), and
 * a later document must be able to replace a draft's figure whose provenance names no document.
 */
import { incomingDocumentOutranksStored } from '../config/field-priority-matrix.js';
import { isThirdPartyCopy, type FieldDocumentRef } from '../../config/document-field-order.mjs';

/** One value one of the IPO's active documents printed (`document_field_receipts`). */
export interface TableReceipt {
  sourceText?: string | null;
  rowKey: string;
  fieldName: string;
  document: FieldDocumentRef;
  /** The value as that document printed it. */
  value?: string | null;
}

export interface FinancialColumnRank {
  /** A higher-ranked document printed this column: the stored value stays. */
  keepStored: boolean;
  /** The document to rank this one against when the stored provenance names none. */
  storedDocument?: FieldDocumentRef;
  /** What each other RHP, corrigendum or prospectus printed for this column. */
  finalPrinted?: ReadonlyArray<string | null>;
}

export function rankFinancialColumn(
  receipts: readonly TableReceipt[],
  incoming: FieldDocumentRef,
  tableName: 'financial_statements' | 'financial_data',
  rowKey: string,
  fieldName: string
): FinancialColumnRank {
  let printer: FieldDocumentRef | null = null;
  const finalPrinted: Array<string | null> = [];
  for (const r of receipts) {
    if (r.rowKey !== rowKey || r.fieldName !== fieldName) continue;
    if (r.document.documentId === incoming.documentId) continue;
    // OD-375: a third-party copy's record never holds its figure against an official read.
    if (r.document.docType !== 'DRHP' && r.document.docType !== 'PRICE_BAND_AD' && !isThirdPartyCopy(r.document)) finalPrinted.push(r.value ?? null);
    if (!printer || incomingDocumentOutranksStored(printer, r.document, fieldName, tableName) === true) printer = r.document;
  }
  if (printer) {
    return { keepStored: incomingDocumentOutranksStored(printer, incoming, fieldName, tableName) === false, storedDocument: printer, finalPrinted };
  }
  // No record (the draft's save failed, or it predates receipts): every offer document is at least a draft.
  const draft: FieldDocumentRef = { docType: 'DRHP' };
  return incomingDocumentOutranksStored(draft, incoming, fieldName, tableName) === true
    ? { keepStored: false, storedDocument: draft }
    : { keepStored: false };
}
