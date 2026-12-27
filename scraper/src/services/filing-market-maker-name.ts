/**
 * `ipo_details.market_maker_name` from the sentence in which the offer document appoints the market maker
 * (scripts/market_maker_name.py). SME only, and never from a scanned page.
 */
import { nameOrNull } from '@ipodhan/shared/utils/name-check';
import { mappedField } from './filing-clearable-columns.js';
import type { ExtractedField, FilingDocType } from './filing-persister';

export function marketMakerNameFromExtraction(
  fields: Record<string, ExtractedField>,
  docType: FilingDocType,
  segment: string | null
): string | null {
  if (docType === 'PRICE_BAND_AD' || segment !== 'SME') return null;
  const f = fields[mappedField('ipo_details', 'marketMakerName')];
  if (!f?.check?.passed || !f.page || typeof f.value !== 'string') return null;
  if (f.source_text && f.source_text !== 'TEXT') return null;
  const name = nameOrNull(f.value);
  return name && name.length <= 255 ? name : null;
}
