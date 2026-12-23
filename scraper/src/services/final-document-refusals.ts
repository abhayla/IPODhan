/**
 * A value the final offer document (RHP, prospectus) was read and refused. The column stays blank, or as
 * stored: a draft never fills it (spec §1 document type order, OD-30). The record is a
 * `field_extraction_failures` row, so the nightly document-gaps list shows it too.
 */
export const FINAL_DOCUMENT_REFUSED = 'FINAL_DOCUMENT_REFUSED';

export interface FinalRefusal {
  tableName: 'ipos' | 'ipo_details';
  fieldName: string;
  value: string | null;
  why: string;
}

/** `table.column` of every open refusal. */
export function refusedByFinalDocument(
  failures: ReadonlyArray<{ tableName: string; fieldName: string; ruleId?: string | null }>
): Set<string> {
  return new Set(failures.filter((f) => f.ruleId === FINAL_DOCUMENT_REFUSED).map((f) => `${f.tableName}.${f.fieldName}`));
}

export const printableValue = (value: unknown): string | null =>
  value === null || value === undefined ? null : typeof value === 'object' ? JSON.stringify(value) : String(value);
