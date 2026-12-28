/**
 * Decisions for a live (upcoming or open) IPO's values (coordinator rulings on D203 fix 1, 28 Dec 2026):
 * one exchange replaces the other's value only for a record proven to be that IPO, and the open and close
 * dates come as a pair from one source, never one from each.
 */
import { strictIdentityCompanyName } from '@ipodhan/shared/utils/identity-decoration';
import type { ScraperSource } from '../config/field-priority-matrix';

export const DATE_PAIR = ['openDate', 'closeDate'] as const;
type DateName = (typeof DATE_PAIR)[number];

const isExchange = (source: unknown): boolean => source === 'NSE' || source === 'BSE';

export function unprovenExchangeSwap(holder: unknown, incoming: unknown, proven: boolean): boolean {
  return !proven && holder !== incoming && isExchange(holder) && isExchange(incoming);
}

const day = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};

/**
 * True when resolving this record's two dates one by one could leave them from two sources, so
 * neither may change. An admin's date is a deliberate override and stands outside the rule.
 */
export function datePairRefused(input: {
  source: ScraperSource;
  held: { openDate: unknown; closeDate: unknown; listingDate: unknown; openSource?: ScraperSource | null; closeSource?: ScraperSource | null };
  incoming: { openDate: unknown; closeDate: unknown; listingDate: unknown };
  proven: boolean;
  /** Position in the field's source order; lower wins, -1 is not listed. */
  rank: (field: DateName, source: ScraperSource) => number;
  inOrder: (open: unknown, close: unknown, listing: unknown) => boolean;
}): boolean {
  const { source, held, incoming, proven } = input;
  if (source === 'ADMIN') return false;
  const holder = (f: DateName) => (f === 'openDate' ? held.openSource : held.closeSource) ?? null;
  const changes = DATE_PAIR.filter((f) => day(incoming[f]) !== null && day(incoming[f]) !== day(held[f]));
  if (changes.length === 0) return false;

  const both = day(incoming.openDate) !== null && day(incoming.closeDate) !== null;
  if (both && input.inOrder(held.openDate, held.closeDate, null) && !input.inOrder(incoming.openDate, incoming.closeDate, null)) return true;
  // A record that puts an impossible stored timetable right is judged by the resolution rules, not by rank.
  const repairs =
    both &&
    !input.inOrder(held.openDate, held.closeDate, held.listingDate) &&
    input.inOrder(incoming.openDate, incoming.closeDate, incoming.listingDate);

  let gains = false;
  const movable = DATE_PAIR.map((field) => {
    const by = holder(field);
    if (by === 'ADMIN') return true;
    // Not carried: the stored date stays, so no other source may be known to have given it.
    if (day(incoming[field]) === null) return by === null || by === source || day(held[field]) === null;
    if (day(incoming[field]) === day(held[field])) return true;
    let takes = day(held[field]) === null || by === null || by === source;
    if (!takes && !unprovenExchangeSwap(by, source, proven)) {
      const mine = input.rank(field, source);
      const theirs = input.rank(field, by as ScraperSource);
      takes = repairs || (mine !== -1 && (theirs === -1 || mine < theirs));
    }
    if (takes) gains = true;
    return takes;
  });
  // Only a record that could move one date and not the other would split the pair. One that can move
  // neither is left to the resolution rules, which keep both or (by their escapes) flip both.
  return gains && !movable.every(Boolean);
}

/** The `ipos` values one exchange may take from the other on a live IPO only with the same-IPO proof. */
export const SAME_IPO_PROOF_FIELDS: ReadonlySet<string> = new Set([
  'priceRangeMin', 'priceRangeMax', 'lotSize', 'openDate', 'closeDate', 'allotmentDate', 'listingDate',
]);

/**
 * True when an exchange record may not change what the proof rests on: the name and CIN it compares
 * (whoever holds them), and the offering type. An unproven record that changed one would prove itself
 * on its next cycle. Both write doors ask this.
 */
export function refusesLiveIdentityChange(input: {
  field: string;
  incoming: ScraperSource;
  storedValue: unknown;
  incomingValue: unknown;
  storedName: unknown;
  incomingName: unknown;
  proven: boolean;
}): boolean {
  const { field, storedValue, incomingValue } = input;
  if (!isExchange(input.incoming) || incomingValue === null || incomingValue === undefined) return false;
  // An FPO is a different offering: it never re-types an IPO, whatever else it proves.
  if (field === 'offeringType') return storedValue === 'IPO' && incomingValue === 'FPO';
  if (input.proven) return false;
  const name = (v: unknown) => (typeof v === 'string' ? strictIdentityCompanyName(v) : '');
  if (field === 'companyName') return name(storedValue) !== '' && name(incomingValue) !== name(storedValue);
  if (field === 'cin') return name(input.incomingName) !== name(input.storedName);
  return false;
}
