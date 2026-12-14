/**
 * A52: a write that claims only `status` and `listingDate` as ADMIN (the stuck-closed reconcile) must declare every
 * OTHER key of the payload `upsertIPO` builds as an OD-66 context field, or the consolidator re-stamps it as an ADMIN
 * value and freezes a wrong stored one. Prod 13 Dec 2026: Stanbik Agro kept band 1000/1000, size 75 cr and open date
 * 2025-12-03 (reference 30 / 12.28 cr / 2025-12-12) as ADMIN values, and `slug` was stamped ADMIN too.
 *
 * The list is the payload's own keys (data-persister.ts `ipoData`), not the caller's record keys: `slug`,
 * `listingExchanges` and the others are added inside upsertIPO. Pinned against the real function by
 * tests/unit/services/stuck-closed-admin-claims-a52.test.ts, which fails if the persister adds a key this misses AND
 * that key is filled for the test's fixture (a key that stays undefined for the fixture is not seen).
 */
export const LISTED_CLAIMED_FIELDS: readonly string[] = ['status', 'listingDate'];

const UPSERT_PAYLOAD_KEYS: readonly string[] = [
  'companyName', 'slug', 'segment', 'offeringType', 'sector', 'issueSize', 'priceRangeMin', 'priceRangeMax', 'lotSize',
  'faceValue', 'status', 'openDate', 'closeDate', 'allotmentDate', 'listingDate', 'companyDescription', 'registrar',
  'registrarId', 'leadManagers', 'listingExchanges', 'listingExchange', 'symbol', 'isin', 'cin',
];

/** contextFields for upsertIPO: the payload keys plus the record's own keys, minus the two claimed fields. */
export function listedClaimContextFields(record: Record<string, unknown>): string[] {
  return [...new Set([...UPSERT_PAYLOAD_KEYS, ...Object.keys(record)])].filter((k) => !LISTED_CLAIMED_FIELDS.includes(k));
}
