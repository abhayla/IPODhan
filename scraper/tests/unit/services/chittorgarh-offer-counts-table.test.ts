/**
 * OD-306(2) as amended 31 Dec 2026: the planner over every combination of what the filings, the page and the
 * correction notices can say. Each expected result is derived here from the rule alone: a count is shown only when
 * the filing gives it on that count's own row, and anything unread or unclear is withheld with its reason.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { readChittorgarhIssueStructure } from '../../../src/scrapers/chittorgarh-detail-issue-structure.js';
import { planIssueStructureFill, type StoredStructure, type LastWritten } from '../../../src/services/chittorgarh-issue-structure-plan.js';

const RUNWAL = readFileSync(join(__dirname, '../../fixtures/chittorgarh/chittorgarh-runwal-enterprises-detail-2026-10-02.html'), 'utf8');

const CAPTURED = readChittorgarhIssueStructure(RUNWAL);

/** The page's total; a filing that differs is 1,600 shares away. */
const PAGE_TOTAL = 5651200;
const DELTA = 1600;
const SALE = 1080000;

const COLUMNS = [
  { column: 'marketMakerShares', value: 544000, label: 'Market Maker Reservation Portion', neighbour: 'Anchor Investor Portion' },
  { column: 'niiSharesOffered', value: 2547200, label: 'Non-Institutional Portion', neighbour: 'Retail Portion' },
] as const;

/** What the newest filing (the prospectus) says about the count. */
const NEWEST = ['own-row', 'neighbour-row', 'absent', 'two-figures'] as const;
/** What the older filing (the RHP) says about it. */
const OLDER = ['agrees', 'differs', 'none'] as const;
const FILING_DATE = ['known', 'missing'] as const;
const OFFER_FOR_SALE = ['read', 'none', 'unread'] as const;
/** Which filing gave the offer total. `two-newest` = two prospectus reads with different totals. */
const TOTAL_FROM = ['newest', 'older', 'not-read', 'two-newest'] as const;
/** Does the filing's total (or, with no total read, its fresh count) agree with the page's? */
const AGAINST_PAGE = ['equal', 'different'] as const;
const NOTICE = ['none', 'checked', 'unchecked'] as const;

function cases() {
  return COLUMNS.flatMap((col) =>
    NEWEST.flatMap((newest) =>
      OLDER.flatMap((older) =>
        FILING_DATE.flatMap((date) =>
          OFFER_FOR_SALE.flatMap((sale) =>
            TOTAL_FROM.flatMap((totalFrom) =>
              AGAINST_PAGE.flatMap((against) => NOTICE.map((notice) => ({ col, newest, older, date, sale, totalFrom, against, notice })))
            )
          )
        )
      )
    )
  );
}
type Case = ReturnType<typeof cases>[number];

/** The rule, written from decision 1 of row E-maharaja-mm-shares-blank and D104 (a page that agrees). */
function expectation(c: Case): { clash: boolean; shown: boolean } {
  const unclearTotal = c.totalFrom === 'two-newest';
  // Only a prospectus fresh count, with nothing offered for sale, may overrule an older filing's total.
  const freshOverrules = c.totalFrom === 'older' && c.sale === 'none';
  const clash = unclearTotal || (c.against === 'different' && !freshOverrules);
  if (c.notice === 'unchecked' || c.newest === 'two-figures' || c.older === 'differs') return { clash, shown: false };
  if (clash) return { clash, shown: c.newest === 'own-row' && (c.totalFrom === 'newest' || c.totalFrom === 'older') };
  return { clash, shown: c.newest === 'own-row' || c.older === 'agrees' };
}

function run(c: Case, mineStored: boolean) {
  const { column, value, label, neighbour } = c.col;
  const row = (words: string, n: number) => `${words} ${n.toLocaleString('en-IN')} Equity Shares of face value of Rs 10 each`;
  const newestPages = {
    'own-row': [row(label, value)],
    'neighbour-row': [`${label}\n${row(neighbour, value)}`],
    absent: ['nothing about the offer table'],
    'two-figures': [row(label, value), row(label, value + DELTA)],
  }[c.newest];
  const olderPages = { agrees: [row(label, value)], differs: [row(label, value + DELTA)], none: ['nothing here either'] }[c.older];

  const sold = c.sale === 'read' ? SALE : 0;
  const receipt = (field: string, n: number, docType: string) => ({ table: 'ipo_valuation', field, value: String(n), docType });
  const filed = c.against === 'equal' ? PAGE_TOTAL : PAGE_TOTAL + DELTA;
  const other = c.against === 'equal' ? PAGE_TOTAL + DELTA : PAGE_TOTAL;
  const fresh = PAGE_TOTAL - sold;
  const newestReceipts = {
    newest: [receipt('totalSharesAtCap', filed, 'PROSPECTUS')],
    older: [receipt('sharesAtCap', fresh, 'PROSPECTUS')],
    'not-read': [receipt('sharesAtCap', c.against === 'equal' ? fresh : fresh + DELTA, 'PROSPECTUS')],
    // With no filing date the two reads arrive in either order.
    'two-newest': (c.date === 'known' ? [filed, other] : [other, filed]).map((n) => receipt('totalSharesAtCap', n, 'PROSPECTUS')),
  }[c.totalFrom];
  const olderReceipts = c.totalFrom === 'older' ? [receipt('totalSharesAtCap', filed, 'RHP')] : [];
  if (c.sale === 'read') olderReceipts.push(receipt('ofsShares', SALE, 'RHP'));
  const receipts = c.date === 'known' ? [...newestReceipts, ...olderReceipts] : [...olderReceipts, ...newestReceipts];

  const stored: StoredStructure = {
    ipos: { objectives: null, companyName: 'Runwal Enterprises Ltd.', companyWebsite: null },
    details: mineStored ? { [column]: value } : null,
    valuation: null,
    reservation: [],
    receipts,
  };
  const page = {
    ...CAPTURED,
    totalShares: PAGE_TOTAL,
    freshShares: c.sale === 'unread' ? null : fresh,
    ofsShares: c.sale === 'unread' ? null : sold,
    sharesPreIssue: null,
    sharesPostIssue: null,
    marketMakerName: null,
    marketMakerShares: column === 'marketMakerShares' ? value : null,
    reservation: column === 'niiSharesOffered' ? [{ category: 'NII', shares: value, maxAllottees: null }] : [],
  };
  const mine: LastWritten = (t, f) => (mineStored && t === 'ipo_details' && f === column ? String(value) : undefined);
  const notice = { printedBlank: false, finalProspectus: true, uncheckedCorrigendum: c.notice === 'unchecked', percentages: null, exchangeOffered: null, exchangeEmployee: null };
  return planIssueStructureFill(page, stored, mine, undefined, [...olderPages, ...newestPages], notice, newestPages);
}

/** What is wrong with the plan for this case, or null. */
function fault(c: Case, mineStored: boolean): string | null {
  const { column, value } = c.col;
  const want = expectation(c);
  const plan = run(c, mineStored);
  const written = plan.ipo_details[column];
  const wanted = want.shown ? (mineStored ? undefined : value) : mineStored ? null : undefined;
  const name = `${column} newest=${c.newest} older=${c.older} date=${c.date} sale=${c.sale} total=${c.totalFrom}/${c.against} notice=${c.notice} stored=${mineStored}`;
  if (written !== wanted) return `${name}: wrote ${String(written)}, expected ${String(wanted)}`;
  if (want.clash && !want.shown && !plan.withheld[column]) return `${name}: withheld with no reason`;
  return null;
}

describe('share counts against a page, every combination', () => {
  it.each(COLUMNS.map((c) => c.column))('follows the rule for %s, filled blank or already ours', (column) => {
    const own = cases().filter((c) => c.col.column === column);
    const faults = own.flatMap((c) => [fault(c, false), fault(c, true)]).filter((f): f is string => f !== null);
    expect(own).toHaveLength(1728);
    expect({ count: faults.length, first: faults.slice(0, 12) }).toEqual({ count: 0, first: [] });
  });
});
