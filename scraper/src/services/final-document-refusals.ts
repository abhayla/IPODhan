/**
 * A value the final offer document (RHP, prospectus) was read and refused. The column stays blank, or as
 * stored: a draft never fills it (spec §1 document type order, OD-30). The record is the open
 * `field_extraction_failures` row `document-refusals.ts` writes, whose cause starts with the document type.
 */
/** Rule ids of a value a document check refused (never a miss or an absence). */
export const REFUSAL_RULE = /^(DOC_CHECK|DOC_HOLD|FIELD_RULE|WRITE_GATE):/;

export const isFinalDocumentCause = (cause: string | null | undefined): boolean => /^(RHP|PROSPECTUS):/.test(cause ?? '');

/** Columns holding a second copy of the same printed figure: refused with it. */
const COPIES: Readonly<Record<string, string>> = {
  'ipos.faceValue': 'ipo_details.faceValue',
  'ipos.companyDescription': 'ipo_details.companyDescription',
  'ipos.allotmentDate': 'ipo_details.basisOfAllotmentDate',
};

export function refusedKeys(rows: ReadonlyArray<{ tableName: string; fieldName: string }>): Set<string> {
  const keys = rows.map((r) => `${r.tableName}.${r.fieldName}`);
  return new Set([...keys, ...keys.flatMap((k) => (COPIES[k] ? [COPIES[k]] : []))]);
}

/** `table.column` of every open refusal of a final document. */
export function refusedByFinalDocument(
  failures: ReadonlyArray<{ tableName: string; fieldName: string; ruleId?: string | null; cause?: string | null }>
): Set<string> {
  return refusedKeys(failures.filter((f) => REFUSAL_RULE.test(f.ruleId ?? '') && isFinalDocumentCause(f.cause)));
}
