/**
 * Requirement 11.1 (W11): which changed values NSE or BSE may put in place of the ones they gave
 * themselves, beyond the per-field grants of the priority matrix. The caller has already established the
 * refresh window; who wins between two SOURCES is decided by the consolidator, never here.
 */
import type { ScraperSource } from '../config/field-priority-matrix.js';

/**
 * Not an exchange's own statement: the segment and offering type are classified by a reader, the venue
 * set is a union, status follows the dates, and the exchange's issue-size figure is never stored.
 */
const NEVER_REVISED: ReadonlySet<string> = new Set(['segment', 'offeringType', 'listingExchanges', 'status', 'issueSize']);

/** An exchange writes "not stated" as an empty string, an empty list or a zero. */
function statesNothing(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  return String(value).trim() === '' || Number(value) === 0;
}

const sameNumber = (a: unknown, b: unknown): boolean => !statesNothing(a) && !statesNothing(b) && Number(a) === Number(b);

export function exchangeMayRevise(input: {
  fieldName: string;
  source: ScraperSource;
  incomingValue: unknown;
  /** This record's own fields. */
  record: Record<string, unknown>;
  /** The stored IPO row. */
  stored: Record<string, unknown> | null | undefined;
}): boolean {
  const { fieldName, source, record, stored } = input;
  if (source !== 'NSE' && source !== 'BSE') return false;
  if (NEVER_REVISED.has(fieldName) || statesNothing(input.incomingValue)) return false;
  // A lot belongs to a price band: it moves only with a record that states the band now on the page
  // (a band moving with its lot is `completeLiveTermsMove`).
  if (fieldName === 'lotSize') {
    return sameNumber(record.priceRangeMin, stored?.priceRangeMin) && sameNumber(record.priceRangeMax, stored?.priceRangeMax);
  }
  return true;
}
