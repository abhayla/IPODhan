/**
 * A13: may a later offer document replace the value an earlier one stored in a cover column
 * (`ipos.lead_managers`, `ipos.registrar`, `ipos.objectives`)? The one decision for the live path
 * (filing-persister) and the repair of stored rows.
 *
 * Yes only when a document stored the value AND the incoming document outranks every document known
 * to have printed it (provenance lineage and text receipts). Anything unknown keeps the stored value,
 * so a website, exchange or ADMIN value is never replaced here. A list is replaced whole, and never
 * by a shorter one: the reader may have cut it off. The ruled objects table is the exception (OD-325):
 * it is read whole, up to its own total, or not at all.
 */
import { normalizeReceiptValue } from '../../config/plan-supersession-rule.mjs';
import { incomingDocumentOutranksStored } from '../config/field-priority-matrix.js';
import type { FieldDocumentRef } from '../../config/document-field-order.mjs';

export const COVER_COLUMNS = ['leadManagers', 'registrar', 'objectives'] as const;
export type CoverColumn = (typeof COVER_COLUMNS)[number];

export interface CoverSupersedeInput {
  column: CoverColumn;
  stored: unknown;
  incoming: unknown;
  incomingDocument: FieldDocumentRef;
  /** The stored value's `field_sources` row, null when it has none. */
  provenance: { source?: string | null; dataLineage?: unknown } | null | undefined;
  /** Text-layer receipts this IPO's active documents wrote for the column. */
  receipts: ReadonlyArray<{ value: string; document: FieldDocumentRef }>;
}

export function laterDocumentSupersedes(input: CoverSupersedeInput): boolean {
  const { column, stored, incoming, incomingDocument, provenance, receipts } = input;
  // Every filing document type writes `field_sources.source` as DRHP.
  if (provenance?.source !== 'DRHP') return false;
  if (column !== 'registrar') {
    if (!Array.isArray(stored) || !Array.isArray(incoming)) return false;
    const wholeTable = column === 'objectives' && incoming.every((o) => (o as { basis?: unknown })?.basis === 'table');
    if (incoming.length === 0 || (incoming.length < stored.length && !wholeTable)) return false;
  }
  const storedValue = normalizeReceiptValue(stored);
  if (storedValue === null || normalizeReceiptValue(incoming) === null) return false;

  const lineage = (provenance.dataLineage ?? null) as { docType?: string; documentId?: string | null } | null;
  const printers: FieldDocumentRef[] = receipts.filter((r) => r.value === storedValue).map((r) => r.document);
  // The lineage document is already listed, with its filing date, when its receipt is here.
  if (lineage?.docType && !printers.some((p) => p.documentId && p.documentId === lineage.documentId)) {
    printers.push({ docType: lineage.docType, documentId: lineage.documentId ?? null });
  }
  return (
    printers.length > 0 &&
    printers.every((printer) => incomingDocumentOutranksStored(printer, incomingDocument, column, 'ipos') === true)
  );
}

/**
 * The highest-ranked document whose receipt prints the stored value, for a provenance row that names
 * none (the walk writes no lineage). The consolidator keeps such a list, so the persister records
 * the printer before the write; otherwise the column and its child rows would part.
 */
export function printingDocument(
  column: CoverColumn,
  stored: unknown,
  receipts: CoverSupersedeInput['receipts']
): FieldDocumentRef | null {
  const storedValue = normalizeReceiptValue(stored);
  let best: FieldDocumentRef | null = null;
  for (const r of receipts) {
    if (r.value !== storedValue) continue;
    if (!best || incomingDocumentOutranksStored(best, r.document, column, 'ipos') === true) best = r.document;
  }
  return best;
}

export type CoverReceipt = CoverSupersedeInput['receipts'][number];

/** The value a stored row should hold now: the best later document's own read, or null to keep it. */
export function pickSupersedingReceipt(
  input: Omit<CoverSupersedeInput, 'incoming' | 'incomingDocument'>
): { value: unknown; document: FieldDocumentRef } | null {
  let best: { value: unknown; document: FieldDocumentRef } | null = null;
  for (const receipt of input.receipts) {
    let value: unknown = receipt.value;
    if (input.column !== 'registrar') {
      try {
        value = JSON.parse(receipt.value);
      } catch {
        continue;
      }
    }
    if (normalizeReceiptValue(value) === normalizeReceiptValue(input.stored)) continue;
    if (!laterDocumentSupersedes({ ...input, incoming: value, incomingDocument: receipt.document })) continue;
    if (!best || incomingDocumentOutranksStored(best.document, receipt.document, input.column, 'ipos') === true) {
      best = { value, document: receipt.document };
    }
  }
  return best;
}
