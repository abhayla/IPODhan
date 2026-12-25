/**
 * OD-342 (row E-reread-overwrites-dates). An offer document prints the timetable as planned and is not
 * reprinted when a window is extended (spec 1.2.1), so re-reading it put the original dates over the
 * revised ones. The one decision, asked by the persister and by the consolidator's write doors.
 *
 * Two departures from spec 1.2.1 ("the document is not a source for these fields"), ruled by the
 * coordinator 25 Dec 2026: a document still fills a blank, and a price band advertisement stating a
 * LATER date than the stored one is still heard, because an extension or postponement only moves later.
 */
import { toUtcEpochDay } from '../utils/date-string-parsing.js';

const BID_DATE_FIELDS: ReadonlySet<string> = new Set(['openDate', 'closeDate', 'allotmentDate', 'listingDate']);

export function documentBidDateRefused(params: {
  fieldName: string;
  docType: string | undefined;
  storedValue: unknown;
  /** The stored value's provenance source; null/undefined when nothing records one. */
  storedSource: string | null | undefined;
  incomingValue: unknown;
}): boolean {
  const { fieldName, docType, storedValue, storedSource, incomingValue } = params;
  if (!BID_DATE_FIELDS.has(fieldName)) return false;
  const blank = (v: unknown) => v === null || v === undefined || v === '';
  if (blank(storedValue) || blank(incomingValue)) return false;
  if (storedSource === 'DRHP') return false;
  const stored = toUtcEpochDay(storedValue);
  const incoming = toUtcEpochDay(incomingValue);
  // An unreadable date on either side cannot be shown to be the same or later: keep the stored one.
  if (stored === null || incoming === null) return true;
  if (stored === incoming) return false;
  const officialHolder = storedSource === 'NSE' || storedSource === 'BSE' || storedSource === 'ADMIN';
  return !(docType === 'PRICE_BAND_AD' && incoming > stored && !officialHolder);
}
