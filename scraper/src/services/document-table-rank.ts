/**
 * A table or column a higher-ranked offer document printed is not replaced or lost because a weaker
 * document was read later (spec §1 document type order, OD-30, OD-154). The order per column is the one
 * `incomingDocumentOutranksStored` gives; the financial tables rank in financial-document-rank.ts.
 */
import { normalizeReceiptValue } from '../../config/plan-supersession-rule.mjs';
import { incomingDocumentOutranksStored } from '../config/field-priority-matrix.js';
import type { FieldDocumentRef } from '../../config/document-field-order.mjs';
import type { TableReceipt } from './financial-document-rank.js';

/** `document_field_receipts.source_text` of a list the document's latest read no longer gives (OD-340). */
export const STALE_RECEIPT_MARK = 'STALE';

/** Documents whose every name receipt is stale: a later complete read rewrites the mark, so they drop out. */
function staleListDocuments(receipts: readonly TableReceipt[]): Set<string | null | undefined> {
  const names = receipts.filter((r) => r.fieldName === 'name');
  const live = new Set(names.filter((r) => r.sourceText !== STALE_RECEIPT_MARK).map((r) => r.document.documentId));
  return new Set(names.map((r) => r.document.documentId).filter((id) => !live.has(id)));
}

/** `rowKey\n fieldName` -> the value of the highest document that printed it and outranks `incoming`. */
function outranking(receipts: readonly TableReceipt[], incoming: FieldDocumentRef, tableName: string): TableReceipt[] {
  const top = new Map<string, TableReceipt>();
  for (const r of receipts) {
    if (r.value === null || r.value === undefined) continue;
    if (incoming.documentId && r.document.documentId === incoming.documentId) continue;
    const key = `${r.rowKey}\n${r.fieldName}`;
    const held = top.get(key);
    if (!held || incomingDocumentOutranksStored(held.document, r.document, r.fieldName, tableName) === true) top.set(key, r);
  }
  return [...top.values()].filter((r) => incomingDocumentOutranksStored(r.document, incoming, r.fieldName, tableName) === false);
}

/** Columns of one row a higher document printed differently: this document may not write them. */
export function columnsHeldByHigherDocument(
  receipts: readonly TableReceipt[],
  incoming: FieldDocumentRef,
  tableName: string,
  rowKey: string,
  values: Readonly<Record<string, unknown>>
): Array<{ column: string; docType: string }> {
  return outranking(receipts, incoming, tableName)
    .filter((r) => r.rowKey === rowKey && r.fieldName in values && normalizeReceiptValue(values[r.fieldName]) !== r.value)
    .map((r) => ({ column: r.fieldName, docType: r.document.docType ?? 'unknown' }));
}

export interface TableRankOptions {
  /** An empty column of this write keeps the stored value (the repository never writes null over it). */
  nullKeeps?: boolean;
  /** A row built from a column another rule owns: its absence loses nothing. */
  followsColumn?: (rowKey: string) => boolean;
  /** The write itself keeps this column of this row (OD-363), so it cannot lose the higher document's value. */
  keeps?: (rowKey: string, fieldName: string) => boolean;
  /** Rows are added or dropped per group; a group no higher document printed is open. */
  groupOf?: (rowKey: string) => string;
  /**
   * OD-340: an RHP may complete a price band advert's list only when the advert's latest read gave no complete
   * list (its receipts are marked stale) and the RHP prints every row the advert did, with the same values.
   */
  advertListMayBeCut?: boolean;
}

/** Why replacing the whole table with `rows` would lose what a higher document printed, else null. */
export function higherDocumentWouldLose(
  receipts: readonly TableReceipt[],
  incoming: FieldDocumentRef,
  tableName: string,
  rows: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  options: TableRankOptions = {}
): string | null {
  const held = outranking(receipts, incoming, tableName);
  const printedKeys = new Set(held.map((r) => r.rowKey));
  for (const r of held) {
    if (options.keeps?.(r.rowKey, r.fieldName)) continue;
    const row = rows.get(r.rowKey);
    if (!row) {
      if (options.followsColumn?.(r.rowKey)) continue;
      return `a ${r.document.docType} printed a row this document does not`;
    }
    const value = normalizeReceiptValue(row[r.fieldName]);
    if (value === r.value || (value === null && options.nullKeeps)) continue;
    return `a ${r.document.docType} printed a different ${r.fieldName}`;
  }
  const group = options.groupOf ?? (() => '');
  const stale = staleListDocuments(receipts);
  const completes = (d: FieldDocumentRef) =>
    options.advertListMayBeCut === true && incoming.docType === 'RHP' && d.docType === 'PRICE_BAND_AD' && stale.has(d.documentId);
  const printedGroups = new Map(
    held.filter((r) => !completes(r.document)).map((r) => [group(r.rowKey), r.document.docType])
  );
  for (const key of rows.keys()) {
    if (!printedKeys.has(key) && printedGroups.has(group(key))) return `a ${printedGroups.get(group(key))} printed the list without this row`;
  }
  return null;
}
