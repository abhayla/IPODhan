export type DocumentFieldOrder = 'PRICE' | 'POST_ISSUE' | 'LISTING' | 'FINAL_FILING';
export interface FieldDocumentRef {
  docType: string | null | undefined;
  documentId?: string | null;
  filingDate?: string | Date | null;
}
export function noteThirdPartyCopy(documentId: string | null | undefined): void;
export function isThirdPartyCopy(ref: FieldDocumentRef | null | undefined): boolean;
export const PRICE_DEPENDENT_ORDER: Readonly<Record<string, number>>;
export const FINAL_POST_ISSUE_ORDER: Readonly<Record<string, number>>;
export const FINAL_FILING_ORDER: Readonly<Record<string, number>>;
export function compareDocumentsForField(
  stored: FieldDocumentRef,
  incoming: FieldDocumentRef,
  order: DocumentFieldOrder
): { outranks: boolean | null; reason: string };
