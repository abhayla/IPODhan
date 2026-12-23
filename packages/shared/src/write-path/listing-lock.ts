// D20 (17 Dec): IPO fields lock 7 days after listing; only NSE or BSE (dates, listing price,
// status) or an admin may change them after that, and the change is flagged. Market price is never
// locked. D54 applies the same lock to the new page fields.
//
// LOG-ONLY: this names what a lock would refuse. Nothing is refused until enforcement is decided.

export const LOCK_DAYS_AFTER_LISTING = 7;

// An allow-list, so market price, identity keys and bookkeeping columns are never judged.
const LOCKED_FIELDS: ReadonlySet<string> = new Set([
  'companyName', 'companyWebsite', 'companyDescription', 'segment', 'offeringType', 'sector',
  'listingExchanges', 'registrar', 'leadManagers', 'objectives', 'issueSize', 'priceRangeMin',
  'priceRangeMax', 'lotSize', 'faceValue', 'status', 'openDate', 'closeDate', 'allotmentDate',
  'listingDate', 'listingPriceHistorical',
]);
const EXCHANGE_MAY_CHANGE: ReadonlySet<string> = new Set([
  'status', 'openDate', 'closeDate', 'allotmentDate', 'listingDate', 'listingPriceHistorical',
]);

export interface ListingLockHit {
  field: string;
  /** FILL = the stored value is blank. Kept apart so the cost of blocking blank fills can be read. */
  kind: 'FILL' | 'CHANGE';
}

export interface ListingLockInput {
  source: string | null | undefined;
  /** Column -> value the write claims. */
  fields: Record<string, unknown>;
  /** The stored row (camelCase columns); null = new or unread, which is not judged. */
  stored: Record<string, unknown> | null | undefined;
  /** Today's IST date, YYYY-MM-DD. */
  today: string;
}

const blank = (v: unknown) => v === null || v === undefined || (Array.isArray(v) ? v.length === 0 : String(v).trim() === '');

// "100.00" and 100 are the same stored figure.
const comparable = (v: unknown): string => {
  if (Array.isArray(v)) return JSON.stringify(v.map(comparable));
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  const s = String(v).trim();
  return s !== '' && Number.isFinite(Number(s)) ? String(Number(s)) : s;
};

function lockedOn(listingDate: unknown, today: string): boolean {
  if (typeof listingDate !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(listingDate)) return false;
  const days = (Date.parse(today) - Date.parse(listingDate.slice(0, 10))) / 86_400_000;
  return days >= LOCK_DAYS_AFTER_LISTING;
}

export function afterListingLockHits({ source, fields, stored, today }: ListingLockInput): ListingLockHit[] {
  if (!stored || stored.status !== 'LISTED' || !lockedOn(stored.listingDate, today)) return [];
  const who = String(source ?? '').trim().toUpperCase();
  if (who === 'ADMIN') return [];
  const exchange = who === 'NSE' || who === 'BSE';
  const hits: ListingLockHit[] = [];
  for (const [field, value] of Object.entries(fields)) {
    // An empty value is silence, not a change (D15).
    if (!LOCKED_FIELDS.has(field) || blank(value)) continue;
    if (exchange && EXCHANGE_MAY_CHANGE.has(field)) continue;
    const held = stored[field];
    if (blank(held)) hits.push({ field, kind: 'FILL' });
    else if (comparable(held) !== comparable(value)) hits.push({ field, kind: 'CHANGE' });
  }
  return hits;
}
