/**
 * Does an exchange list this IPO? Pure decision for the read-only reading
 * scraper/scripts/read-listing-existence.ts (row E-listed-no-price-source-absent).
 *
 * Input is what the exchange masters answered for one LISTED IPO that rests on the 30-day rule alone
 * (floor check d_listed_by_aged_rule_only). A hit counts only when it is plausibly THIS issue:
 * a stored symbol or ISIN can belong to an older company (nse-equity-master.ts: an earlier listing date is
 * the evidence that a company was already listed), so a hit whose name key differs, or whose NSE listing
 * date falls before the issue opened or long after it closed, is FOUND_CONFLICT, never FOUND.
 *
 * OD-264: no hit is evidence of absence only when there was an identifier to look up and the lists carry that
 * kind of issue. Otherwise the answer is UNDETERMINED, never NOT_FOUND.
 */
import { normalizeCompanyName } from '../scrapers/exchange-segment-oracle.js';

export type ListingExistenceVerdict =
  | 'FOUND_ON_EXCHANGE'
  | 'FOUND_CONFLICT'
  | 'NOT_FOUND_ON_NSE_OR_BSE'
  | 'UNDETERMINED_EXCHANGE_LIST_UNAVAILABLE'
  | 'UNDETERMINED_AMBIGUOUS_MATCH'
  | 'UNDETERMINED_NO_IDENTIFIER'
  | 'UNDETERMINED_LISTS_DO_NOT_COVER_TRUSTS';

export interface ExchangeHit {
  by: 'symbol' | 'isin' | 'scripcode' | 'name';
  name: string;
  /** NSE only: ISO day from the master, '' when unparseable. */
  listingIso?: string;
}

export interface ListingExistenceInput {
  companyName: string;
  openDate: string | null;
  closeDate: string | null;
  nse: ExchangeHit | null;
  bse: ExchangeHit | null;
  nseUp: boolean;
  bseUp: boolean;
  /** A lookup key matched more than one exchange row, so no single hit could be taken. */
  ambiguous?: boolean;
  /** The stored row has a symbol, ISIN or BSE scrip code. */
  hasIdentifier: boolean;
  /** REIT, SM REIT or InvIT units. */
  trustUnits: boolean;
}

/** An NSE listing later than this many days after the close date is not this issue's listing. */
export const MAX_DAYS_CLOSE_TO_LISTING = 60;

const DAY_MS = 86_400_000;
const dayNumber = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;

/** Why a hit is not trusted, or null when it is plausibly this issue. */
export function hitConflict(input: Pick<ListingExistenceInput, 'companyName' | 'openDate' | 'closeDate'>, hit: ExchangeHit): string | null {
  if (hit.by !== 'name' && normalizeCompanyName(hit.name) !== normalizeCompanyName(input.companyName)) {
    return `${hit.by} hit names a different company ("${hit.name}")`;
  }
  const iso = hit.listingIso ?? '';
  if (iso) {
    if (input.openDate && dayNumber(iso) < dayNumber(input.openDate)) {
      return `exchange listing date ${iso} is before the issue opened ${input.openDate}`;
    }
    if (input.closeDate && dayNumber(iso) - dayNumber(input.closeDate) > MAX_DAYS_CLOSE_TO_LISTING) {
      return `exchange listing date ${iso} is more than ${MAX_DAYS_CLOSE_TO_LISTING} days after close ${input.closeDate}`;
    }
  }
  return null;
}

export function listingExistenceVerdict(input: ListingExistenceInput): { verdict: ListingExistenceVerdict; conflicts: string[] } {
  const hits = [input.nse, input.bse].filter((h): h is ExchangeHit => h != null);
  const conflicts: string[] = [];
  let confirmed = false;
  for (const h of hits) {
    const c = hitConflict(input, h);
    if (c) conflicts.push(c);
    else confirmed = true;
  }
  if (confirmed) return { verdict: 'FOUND_ON_EXCHANGE', conflicts };
  if (conflicts.length > 0) return { verdict: 'FOUND_CONFLICT', conflicts };
  // No hit, but an exchange key matched several rows: the company may well be listed, so never say not found.
  if (input.ambiguous) return { verdict: 'UNDETERMINED_AMBIGUOUS_MATCH', conflicts };
  if (!input.hasIdentifier) return { verdict: 'UNDETERMINED_NO_IDENTIFIER', conflicts };
  // NSE's REIT and InvIT lists are partial and BSE's active equity list carries no trust units, so absence proves nothing.
  if (input.trustUnits) return { verdict: 'UNDETERMINED_LISTS_DO_NOT_COVER_TRUSTS', conflicts };
  // No hit. An exchange list that failed or came back empty says nothing; only two good lists can say "not found".
  return { verdict: input.nseUp && input.bseUp ? 'NOT_FOUND_ON_NSE_OR_BSE' : 'UNDETERMINED_EXCHANGE_LIST_UNAVAILABLE', conflicts };
}
