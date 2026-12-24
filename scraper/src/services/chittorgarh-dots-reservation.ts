/**
 * D106: the filing prints [●] for its category share counts and Chittorgarh prints figures. The page's
 * figures are written only when every check below holds for this IPO; otherwise the count stays blank
 * with the filing's own reason. One pure decision; the fill plan asks it.
 *
 * Proven inputs: the reader's record of the printed blank; no prospectus and no unchecked corrigendum on
 * file; the categories add up exactly to the page's own total; that total is one the filing prints or an
 * exchange offers (the exchange counts exclude the anchor portion, some also the market maker); and each
 * category is the percentage of the net offer the filing prints. An employee or market maker count moves
 * that net offer, so the page's alone is not taken: the filing or an exchange must give the same figure.
 */
import type { CgIssueStructure } from '../scrapers/chittorgarh-detail-issue-structure.js';
import { shareCountProven, type FilingPages } from './chittorgarh-filing-proof.js';

export interface DotsContext {
  printedBlank: boolean;
  finalProspectus: boolean;
  uncheckedCorrigendum: boolean;
  /** `ipo_details.allocation_pct`, as the filing prints it. */
  percentages: { qib: number | null; nii: number | null; retail: number | null } | null;
  /** Shares offered on the latest exchange subscription reading; never a Chittorgarh one. */
  exchangeOffered: number | null;
  /** Employee shares offered on that reading. */
  exchangeEmployee: number | null;
  /** D108: the upper price and lot, to hold the filing's rupee size against a share count. */
  priceCap?: number | null;
  lotSize?: number | null;
}

export type DotsReservation = { columns: ReadonlyMap<string, number> } | { refused: string };

/** Percentage points: the five IPOs that pass on 24 Dec 2026 are all within 0.001 of the printed split. */
const PCT_SLACK = 0.01;

/** An issue-table row for an employee portion, not a definition or boilerplate that only names it. */
const EMPLOYEE_ROW = /employee\s+reservation\s+portion[\s^*#()\d]{0,12}(?:of\s+)?(?:up\s+to\s+)?(?:\[[^\]]{0,3}\]|[\d,]{3,})\s+equity\s+shares/i;

const COLUMNS = [
  ['QIB', 'qibSharesOffered', 'qib'],
  ['NII', 'niiSharesOffered', 'nii'],
  ['RETAIL', 'retailSharesOffered', 'retail'],
] as const;

export function proveDotsReservation(page: CgIssueStructure, context: DotsContext, pages: FilingPages): DotsReservation {
  if (!context.printedBlank) return { refused: 'the filing is not recorded as printing the counts blank' };
  if (context.finalProspectus) return { refused: 'a prospectus is on file, which prints the counts' };
  if (context.uncheckedCorrigendum) return { refused: 'a corrigendum is on file and not checked' };

  const shares = new Map(page.reservation.map((r) => [r.category, r.shares]));
  const counts = COLUMNS.map(([category]) => shares.get(category));
  if (counts.some((n) => !n)) return { refused: 'the page does not print all of QIB, non-institutional and retail' };
  const reserved = shares.get('EMPLOYEE') ?? 0;
  const marketMaker = page.marketMakerShares ?? shares.get('MARKET_MAKER') ?? 0;
  const total = (counts as number[]).reduce((a, b) => a + b, 0) + reserved + marketMaker;
  if (total !== page.totalShares) return { refused: `categories add up to ${total}, the page's issue is ${page.totalShares ?? 'unknown'}` };

  if (reserved > 0 && reserved !== context.exchangeEmployee && !shareCountProven(pages, 'employeeSharesOffered', reserved)) {
    return { refused: `the page's ${reserved} employee shares are given by neither the filing nor an exchange` };
  }
  if (reserved === 0 && ((context.exchangeEmployee ?? 0) > 0 || pages.some((text) => EMPLOYEE_ROW.test(text)))) {
    return { refused: 'the filing has an employee reservation the page does not print' };
  }
  if (marketMaker === 0 && pages.some((text) => /market\s+maker\s+reservation\s+portion/i.test(text))) {
    return { refused: 'the filing reserves market maker shares the page does not print' };
  }
  if (marketMaker > 0 && !shareCountProven(pages, 'marketMakerShares', marketMaker)) {
    return { refused: `the filing does not give ${marketMaker} market maker shares` };
  }

  const anchor = shares.get('ANCHOR') ?? 0;
  const held =
    shareCountProven(pages, 'totalSharesAtCap', total) ||
    (context.exchangeOffered !== null && [total - anchor, total - anchor - marketMaker].includes(context.exchangeOffered));
  if (!held) return { refused: `the total ${total} is neither printed in the filing nor offered on an exchange` };

  const net = total - reserved - marketMaker;
  for (let i = 0; i < COLUMNS.length; i++) {
    const printed = context.percentages?.[COLUMNS[i][2]];
    if (printed === null || printed === undefined) return { refused: `the filing states no ${COLUMNS[i][0]} percentage` };
    const share = ((counts[i] as number) / net) * 100;
    if (Math.abs(share - printed) > PCT_SLACK) {
      return { refused: `${COLUMNS[i][0]} is ${share.toFixed(2)}% of the net offer, the filing prints ${printed}%` };
    }
  }

  const columns = new Map<string, number>(COLUMNS.map(([, column], i) => [column, counts[i] as number]));
  if (reserved > 0) columns.set('employeeSharesOffered', reserved);
  return { columns };
}
