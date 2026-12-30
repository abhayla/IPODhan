/**
 * The second step of the Chittorgarh list lookup by company name (requirement 1.16), used only when the exact
 * normalised name matched no row: the list spells "Eco Fuel Systems (India) Limited" as "Ecofuel Systems India Ltd.".
 *
 * Equal means equal once spaces, brackets, dots and the legal ending are gone; nothing looser. The exchange must not
 * differ and the open year must be the same, so an earlier offering of the same name is not taken. This step is for
 * this lookup only: the identity normaliser that joins records to a page is not widened.
 */
import type { ChittorgarhIPO } from '../utils/validators.js';

const LEGAL_ENDING = /(?<=[\s.)])(?:(?:private|pvt\.?)\s*)?(?:limited|ltd)[\s.]*$/;

const spacingKey = (name: string): string =>
  name.toLowerCase().trim().replace(LEGAL_ENDING, '').replace(/[\s().[\]]+/g, '');

export interface StoredIssue {
  companyName: string;
  openDate?: string | null;
  listingExchanges?: ('NSE' | 'BSE')[] | null;
}

const year = (date: string | null | undefined): string | null => /^\d{4}/.exec(date ?? '')?.[0] ?? null;

function sameIssue(stored: StoredIssue, row: ChittorgarhIPO): boolean {
  const open = year(stored.openDate);
  if (!open || open !== year(row.openDate)) return false;
  const boards = stored.listingExchanges ?? [];
  if (boards.length === 0 || !row.listingExchange || row.listingExchange === 'BOTH') return true;
  return boards.includes(row.listingExchange);
}

/** Every row that could be this issue. More than one is ambiguous; the caller takes none. */
export function matchBySpacing(stored: StoredIssue, list: readonly ChittorgarhIPO[]): ChittorgarhIPO[] {
  const target = spacingKey(stored.companyName);
  const named = list.filter((row) => spacingKey(row.companyName) === target);
  // Two entries under one key give no match, whichever of them the dates would favour.
  if (named.length > 1) return named;
  return named.filter((row) => sameIssue(stored, row));
}
