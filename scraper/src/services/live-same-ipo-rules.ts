/**
 * Which values an exchange record may not change until it is proven to be the row's IPO (requirement 3.2).
 * A symbol is reused and mistyped, so a match on it alone does not let a record rewrite who the page is about.
 */
import { strictIdentityCompanyName } from '@ipodhan/shared/utils/identity-decoration';
import type { ScraperSource } from '../config/field-priority-matrix';

const isExchange = (source: unknown): boolean => source === 'NSE' || source === 'BSE';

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
