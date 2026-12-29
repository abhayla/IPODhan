// Requirement 1.18: an ISIN or symbol must not take a record from its own page to one that cannot be its offering.
import { daysBetweenIso } from './link-score';
import { companyNameRelation, isSettledPage, judgeEarlyPage, type EarlyRow, type JoinRow } from './early-row';
import type { IdentityRules } from './rules';

export interface KeyPage {
  companyName: string;
  status?: string | null;
  openDate?: string | null;
  closeDate?: string | null;
  listingDate?: string | null;
}

/**
 * The page reached by the identifier cannot be taken on the identifier alone: another offering type (OD-35),
 * opened more than the window away, or a symbol (reused over time, OD-69) on another company's finished page.
 */
export function keyPageIsDoubtful(
  record: { name: string; openDate?: string | null; offeringType?: string | null },
  page: KeyPage & { offeringType?: string | null },
  key: 'isin' | 'symbol',
  windowDays: number
): boolean {
  if (record.offeringType && page.offeringType && record.offeringType !== page.offeringType) return true;
  const gap = daysBetweenIso(record.openDate, page.openDate ?? page.closeDate ?? page.listingDate);
  if (gap !== null && Math.abs(gap) > windowDays) return true;
  return key === 'symbol' && isSettledPage(page) && companyNameRelation(page.companyName, record.name) !== 'SAME';
}

/** The record's own pages: same name by the one fixed rule. HELD counts: it is its page, and it waits there. */
export function ownSameNamePages<T extends JoinRow>(record: Omit<EarlyRow, 'id'>, rows: readonly T[], rules: IdentityRules, keyPageId: string) {
  return rows
    .filter((row) => row.id !== keyPageId)
    .map((row) => ({ row, ...judgeEarlyPage(record, row, rules) }))
    .filter((j) => j.relation === 'SAME' && j.verdict !== 'NO');
}
