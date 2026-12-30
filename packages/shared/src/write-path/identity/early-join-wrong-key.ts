// Requirement 1.18: an ISIN or symbol must not take a record from its own page to one that cannot be its offering.
import { daysBetweenIso } from './link-score';
import { judgeEarlyPage, type EarlyRow } from './early-row';
import type { IdentityRules } from './rules';

export interface KeyPage extends Omit<EarlyRow, 'id'> {
  listingDate?: string | null;
  offeringType?: string | null;
}

/**
 * The page reached by the identifier cannot be taken on the identifier alone: another offering type (OD-35),
 * opened more than the window away, or a symbol (reused over time, OD-69) on a page that rule 1.18 would not
 * join by its very same name - the record may then have a page of its own.
 */
export function keyPageIsDoubtful(
  record: Omit<EarlyRow, 'id'> & { offeringType?: string | null },
  page: KeyPage,
  key: 'isin' | 'symbol',
  rules: IdentityRules,
  openedOn: string | null | undefined = record.openDate
): boolean {
  if (record.offeringType && page.offeringType && record.offeringType !== page.offeringType) return true;
  const gap = daysBetweenIso(openedOn, page.openDate ?? page.closeDate ?? page.listingDate);
  if (gap !== null && Math.abs(gap) > rules['early.window_days']) return true;
  if (key !== 'symbol') return false;
  const { relation, verdict } = judgeEarlyPage(record, page, rules);
  return relation !== 'SAME' || verdict !== 'JOIN';
}
