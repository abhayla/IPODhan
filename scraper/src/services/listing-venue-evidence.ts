/**
 * Row E-nse-listed-flag-wrong: which of a LISTED row's two stored exchanges do the exchanges' own lists bear out?
 * Used by scripts/repair-listing-venues.ts. Rows got both boards from the pre-W-145 aggregator default 'BOTH';
 * the write doors refuse that now (data-persister.ts, listing-exchange-resolution.ts).
 */
import { violatesSmeSingleExchange, type ListingExchange } from './listing-exchange-resolution.js';
import { normalizeCompanyName } from '../scrapers/exchange-segment-oracle.js';
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import type { NseMasterIndex } from '../scrapers/nse-equity-master.js';
import type { BseScripMaster } from '../scrapers/bse-scrip-master.js';

export interface VenueRow {
  companyName: string;
  isin: string | null;
  symbol: string | null;
  bseScripCode: string | null;
}

/** `null` = the list cannot answer (no ISIN to prove an absence with); never read as "not listed". */
export interface VenuePresence {
  onNse: boolean | null;
  onBse: boolean | null;
}

export function venuePresence(row: VenueRow, nse: NseMasterIndex, bse: BseScripMaster): VenuePresence {
  const isin = row.isin?.toUpperCase() || null;
  const nseName = normalizeCompanyNameForMatching(row.companyName);
  const bseName = normalizeCompanyName(row.companyName);
  // A symbol alone never counts: NSE and BSE tickers share a namespace with other companies.
  const onNse =
    (isin !== null && nse.rows.some((r) => r.isin === isin)) || nse.byName.has(nseName) || nse.ambiguousNames.has(nseName);
  const onBse =
    (isin !== null && bse.byIsin.has(isin)) ||
    (row.bseScripCode !== null && bse.rows.some((r) => r.scripCode === row.bseScripCode)) ||
    bse.byName.has(bseName);
  return { onNse: onNse ? true : isin ? false : null, onBse: onBse ? true : isin ? false : null };
}

export type VenueDecision =
  | { action: 'KEEP'; reason: 'ONE_EXCHANGE' | 'BOTH_LIST_IT' | 'UNPROVEN' }
  | { action: 'SET'; value: ListingExchange[]; reason: 'ONLY_NSE_LISTS_IT' | 'ONLY_BSE_LISTS_IT' | 'ON_NEITHER_EXCHANGE' };

export function decideVenues(input: VenuePresence & { segment: string | null; stored: readonly string[] }): VenueDecision {
  const { segment, stored, onNse, onBse } = input;
  if (stored.length < 2) return { action: 'KEEP', reason: 'ONE_EXCHANGE' };
  if (violatesSmeSingleExchange(segment, stored)) {
    // An SME issue has one board, so finding it on one settles the other.
    if (onNse === true && onBse !== true) return { action: 'SET', value: ['NSE'], reason: 'ONLY_NSE_LISTS_IT' };
    if (onBse === true && onNse !== true) return { action: 'SET', value: ['BSE'], reason: 'ONLY_BSE_LISTS_IT' };
    if (onNse === true && onBse === true) return { action: 'KEEP', reason: 'UNPROVEN' };
    return { action: 'SET', value: [], reason: 'ON_NEITHER_EXCHANGE' };
  }
  if (onNse === true && onBse === true) return { action: 'KEEP', reason: 'BOTH_LIST_IT' };
  // Mainboard: only NSE is ever removed (its two lists are complete); a BSE miss proves nothing here.
  if (onNse === false && onBse === true) return { action: 'SET', value: ['BSE'], reason: 'ONLY_BSE_LISTS_IT' };
  return { action: 'KEEP', reason: 'UNPROVEN' };
}
