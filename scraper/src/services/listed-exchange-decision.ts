/**
 * What the exchanges' own lists of listed securities prove about one LISTED row: a board it lists on that we do not
 * show, and the symbol NSE trades it under. The issue feeds never say either after the issue closes (M.K. Sons is
 * MKSONS in the issue feed and MKJEWELS on the list). Matched by ISIN only, and only when both names are one company.
 */
import { nameSimilarity } from '@ipodhan/shared/write-path';
import { holdsListingSet, type ListingExchange } from './listing-exchange-resolution.js';

export interface ListedRow {
  companyName: string;
  segment: string | null;
  symbol: string | null;
  stored: readonly string[];
  /** Source of `ipos.listingExchanges`, null when untracked. */
  storedSource: string | null;
  /** Source of `ipos.symbol`, null when untracked. */
  symbolSource?: string | null;
  /** `ipo_details.exchanges`: what an offer document or a page states. */
  documentExchanges: readonly string[] | null;
}

/** The record each exchange's list holds under the row's ISIN, or null. */
export interface ListedRecords {
  nse: { symbol: string; name: string; board: 'MAIN' | 'SME' | 'TRUST' } | null;
  bse: { name: string } | null;
}

export type HeldReason = 'NAME_DIFFERS' | 'ADMIN_HELD' | 'DOCUMENT_SILENT' | 'SME_ONE_BOARD';

export interface ListedDecision {
  /** The new exchange list; absent when nothing is added. Never shorter than the stored one. */
  exchanges?: ListingExchange[];
  symbol?: string;
  /** Stored boards whose list does not hold the ISIN: reported, never removed. */
  unlisted?: ListingExchange[];
  held: HeldReason[];
}

export function decideListedIdentity(row: ListedRow, listed: ListedRecords, nameMin: number): ListedDecision {
  const held = new Set<HeldReason>();
  const same = (name: string) => {
    const ok = nameSimilarity(row.companyName, name) >= nameMin;
    if (!ok) held.add('NAME_DIFFERS');
    return ok;
  };
  const nse = listed.nse && same(listed.nse.name) ? listed.nse : null;
  const bse = listed.bse && same(listed.bse.name) ? listed.bse : null;
  const out: ListedDecision = { held: [] };
  if (nse && nse.symbol !== row.symbol) {
    if (row.symbolSource === 'ADMIN') held.add('ADMIN_HELD');
    else out.symbol = nse.symbol;
  }
  const unlisted = (row.stored as ListingExchange[]).filter((e) => !(e === 'NSE' ? listed.nse : listed.bse));
  if (unlisted.length > 0) out.unlisted = unlisted;

  const found: ListingExchange[] = [...(nse ? (['NSE'] as const) : []), ...(bse ? (['BSE'] as const) : [])];
  let add = found.filter((e) => !row.stored.includes(e));
  if (add.length > 0 && row.storedSource === 'ADMIN') {
    held.add('ADMIN_HELD');
    add = [];
  }
  // An SME issue has one board, so a second one is added only where the row is proven mainboard. An empty list may
  // take the single list that names the company.
  const mainboard = row.segment !== 'SME' && nse?.board !== 'SME' && (row.segment === 'MAINBOARD' || !!nse);
  if (add.length > 0 && !mainboard && !(row.stored.length === 0 && found.length === 1)) {
    held.add('SME_ONE_BOARD');
    add = [];
  }
  // OD-129: a set a document states is not widened by a list alone; the document's own record must name the board too.
  if (add.length > 0 && holdsListingSet(row.storedSource ?? undefined)) {
    const stated = add.filter((e) => row.documentExchanges?.includes(e));
    if (stated.length < add.length) held.add('DOCUMENT_SILENT');
    add = stated;
  }
  if (add.length > 0) out.exchanges = [...new Set([...(row.stored as ListingExchange[]), ...add])];
  out.held = [...held];
  return out;
}
