/**
 * NSE's `RATIOS_<SYM>.zip` is its "Ratios / Basis of Issue Price" filing, and what it ships is the
 * price band advertisement. Its rows are typed RATIOS_BASIS_ISSUE_PRICE (W-90), which has no
 * reader, so an IPO whose only copy of the advert is that row never had it read. Such a row is
 * read as the price band advert: same reader, same source rank. Only when the IPO has no
 * PRICE_BAND_AD document, and only for NSE's own archive: a company site's "basis of issue price"
 * file is a banker's certificate, not an advert.
 */
import { isNseRatiosArchiveUrl } from './document-classifier.js';

export interface RatiosReadable {
  type: string;
  url?: string | null;
  extractionStatus?: string | null;
  /** The type on the row, when the reading path sees another: the stored file is named by it. */
  storedType?: string;
}

export function isRatiosAdvert(doc: RatiosReadable, ipoHasPriceBandAd: boolean): boolean {
  return !ipoHasPriceBandAd && doc.type === 'RATIOS_BASIS_ISSUE_PRICE' && isNseRatiosArchiveUrl(doc.url);
}

/** The row as the reading path sees it. A row admitted as having no reader is pending for one. */
export function asReadDocument<T extends RatiosReadable>(
  doc: T,
  ipoHasPriceBandAd: boolean
): T & { storedType?: string } {
  if (!isRatiosAdvert(doc, ipoHasPriceBandAd)) return doc;
  return {
    ...doc,
    type: 'PRICE_BAND_AD',
    storedType: doc.type,
    ...(doc.extractionStatus === 'NOT_EXTRACTABLE' ? { extractionStatus: 'PENDING' } : {}),
  };
}

/** The type the document store filed the bytes under. */
export function storeType(doc: { type: string; storedType?: string }): string {
  return doc.storedType ?? doc.type;
}

/** `docs` must be every document row of ONE IPO. */
export function withRatiosAdverts<T extends RatiosReadable>(docs: T[]): Array<T & { storedType?: string }> {
  const hasAd = docs.some((d) => d.type === 'PRICE_BAND_AD');
  return docs.map((d) => asReadDocument(d, hasAd));
}
