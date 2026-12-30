/**
 * DRHP, RHP and Prospectus are successive versions of one offer document. A source can serve an
 * earlier version under a later one's link (BSE's Prospectus field holding the RHP, Krishna
 * Buildspace, Dec 2026): the file is kept under its own type and the later type is still missing.
 */
const OFFER_DOCUMENT_ORDER = ['DRHP', 'RHP', 'PROSPECTUS'];

export function isEarlierOfferDocument(storedType: string, askedType: string): boolean {
  const stored = OFFER_DOCUMENT_ORDER.indexOf(storedType);
  return stored >= 0 && stored < OFFER_DOCUMENT_ORDER.indexOf(askedType);
}

/**
 * Unchanged only when the server dates the file no later than the day we first stored this address.
 * No date, or any doubt, means download: a replaced file must never be missed.
 */
export function isUnchangedSinceStored(
  head: { status: number; lastModified?: string | null },
  storedAt: Date | null | undefined
): boolean {
  if (head.status !== 200 || !head.lastModified || !storedAt) return false;
  // An HTTP date names its zone (GMT); Date.parse of it does not depend on the server's zone.
  return Date.parse(head.lastModified) <= storedAt.getTime();
}
