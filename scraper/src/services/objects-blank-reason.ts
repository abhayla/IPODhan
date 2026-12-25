/**
 * Why a final offer document leaves "Objects of the issue" blank, when the document itself proves it.
 * The row written to `field_extraction_failures` is what the IPO page reads (web blank-reasons-read).
 */

export const OFS_ONLY_REASON = 'no_fresh_issue_pure_offer_for_sale';
export const FIGURES_DIFFER_REASON = 'objects_figures_differ_between_pages';

type Field = { value?: unknown; page?: unknown; check?: { passed?: unknown; detail?: unknown } | null } | undefined;

export interface ObjectsBlankReason {
  ruleId: 'NOT_PRINTED' | 'EXTRACTION_FAILED';
  cause: string;
}

export function objectsBlankReason(fields: Record<string, unknown> | undefined, docType: string): ObjectsBlankReason | null {
  const table = fields?.objects_table as Field;
  // The reader counts pages from 0.
  const page = typeof table?.page === 'number' ? table.page + 1 : 0;
  if (table?.check?.detail === FIGURES_DIFFER_REASON && Number.isInteger(page) && page > 0) {
    return { ruleId: 'EXTRACTION_FAILED', cause: `${docType} objects_table: ${FIGURES_DIFFER_REASON} (page ${page})` };
  }
  const offer = fields?.objects_of_offer as Field;
  const fresh = (fields?.fresh_issue_amount as Field)?.value;
  const rows = Array.isArray(table?.value) && table.value.length > 0;
  if (offer?.check?.passed === true && offer.check.detail === OFS_ONLY_REASON && !(Number(fresh) > 0) && !rows) {
    return { ruleId: 'NOT_PRINTED', cause: `${docType} objects_of_offer: ${OFS_ONLY_REASON}` };
  }
  return null;
}

export const isObjectsBlankRow = (cause: string): boolean =>
  cause.includes(OFS_ONLY_REASON) || cause.includes(FIGURES_DIFFER_REASON);
