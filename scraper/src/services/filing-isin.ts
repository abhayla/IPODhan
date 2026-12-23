/**
 * Whether the ISIN an offer document states (scripts/company_isin.py) may fill `ipos.isin`.
 * Blank only: an exchange's or admin's ISIN is never overwritten, and an ISIN another IPO holds is refused,
 * because the column feeds identity matching, twin merging and the page link's second source (OD-252).
 */
import { mappedField } from './filing-clearable-columns.js';
import { columnMark } from './ocr-value-mark.js';
import type { FilingExtraction, FilingPersisterDeps, PersistFilingOptions, scraperSourceForDocType } from './filing-persister.js';
import logger from '../utils/logger.js';

export interface DocumentIsin {
  /** The value to write, or null. */
  write: string | null;
  /** Why the document's ISIN is not used, when that needs saying. */
  refused: string | null;
}

/** ISO 6166 check digit, and security type 01 (an equity share; 04 preference, 07/08 debt). */
export function isEquityIsin(isin: string): boolean {
  if (!/^INE[0-9A-Z]{8}[0-9]$/.test(isin) || isin.slice(7, 9) !== '01') return false;
  const digits = [...isin].map((c) => parseInt(c, 36)).join('');
  const total = [...digits].reverse().reduce((sum, d, i) => {
    const n = Number(d) * (i % 2 ? 2 : 1);
    return sum + Math.floor(n / 10) + (n % 10);
  }, 0);
  return total % 10 === 0;
}

export async function documentIsin(input: {
  ipoId: string;
  extraction: FilingExtraction;
  stored: string | null | undefined;
  source: ReturnType<typeof scraperSourceForDocType>;
  options: PersistFilingOptions;
  deps: FilingPersisterDeps;
}): Promise<DocumentIsin> {
  const { ipoId, extraction, options, deps } = input;
  const nothing: DocumentIsin = { write: null, refused: null };
  const field = extraction.fields[mappedField('ipos', 'isin')];
  if (!field?.check?.passed || typeof field.value !== 'string') return nothing;
  const printed = field.value.trim().toUpperCase();
  const stored = input.stored?.trim().toUpperCase() || null;
  if (printed === stored) return nothing;

  const refuse = async (why: string): Promise<DocumentIsin> => {
    logger.warn({ ipoId, printed, stored, docType: options.docType, page: field.page }, `[FilingPersister] document ISIN not used: ${why}`);
    if (options.apply && options.documentId && deps.adminListing) {
      try {
        await deps.adminListing.listForAdmin({
          ipoId, documentId: options.documentId, source: input.source, tableName: 'ipos', fieldName: 'isin', value: printed,
          rule: 'OD-286', detail: { why, stored, page: field.page, quote: field.check.detail ?? null },
        });
      } catch (error) {
        logger.warn({ ipoId, error: error instanceof Error ? error.message : String(error) }, 'document ISIN listing failed (non-fatal); the value is still not written');
      }
    }
    return { write: null, refused: `ipos.isin: ${why}` };
  };

  if (!isEquityIsin(printed)) return refuse(`'${printed}' is not an equity share ISIN with a right check digit`);
  const mark = columnMark(extraction, 'ipos', 'isin');
  if (mark?.sourceText === 'OCR' || mark?.sourceText === 'MIXED') return refuse(`'${printed}' was read by OCR`);
  if (stored) return refuse(`the document states '${printed}', the stored ISIN '${stored}' is kept`);
  const holder = await deps.ipoRepository.findByIsin(printed);
  if (holder && holder.id !== ipoId) return refuse(`'${printed}' is already held by ${holder.slug} (${holder.id})`);
  return { write: printed, refused: null };
}
