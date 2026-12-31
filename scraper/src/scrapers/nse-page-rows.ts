/**
 * The rows of NSE's own page, read when its data service fails. The page hands back only cell text; every
 * decision is made here in Node, because a function sent into the browser cannot call anything of ours.
 * Columns are found by their heading, never by position: an unrecognised column stays blank.
 * Each row goes through the same `transformIPOData` as a data-service record.
 */
import { transformIPOData, parseNSEDate } from './nse-api-client.js';
import { istDateIso } from '../scheduler/due-step-cycle.js';
import type { ScrapedIPO } from '../utils/validators.js';

export interface NSEPageTable {
  headers: string[];
  rows: string[][];
}

export interface NSEPageReading {
  ipos: ScrapedIPO[];
  /** One sentence per row that could not be read. */
  brokenRows: string[];
  /** Tables whose headings were recognised as an issue list. */
  issueTables: number;
}

const COLUMNS = {
  companyName: /company|issuer|security name/,
  series: /security type|issue type|series/,
  issueStartDate: /(start|open).*date|^(start|open)/,
  issueEndDate: /(end|close).*date|^(end|close)/,
  status: /status/,
  issuePrice: /price/,
  symbol: /^symbol/,
  noOfSharesOffered: /shares offered/,
  listingDate: /listing date/,
} as const;

type Column = keyof typeof COLUMNS;

const BLANK = new Set(['', '-', '--', 'N/A', 'NA']);
/** IPO work covers open, upcoming and closed-within-7-days issues (D177); the page's past tab is longer. */
const CLOSED_DAYS_KEPT = 7;

function findColumns(headers: string[]): Partial<Record<Column, number>> {
  const lower = headers.map((h) => h.replace(/\s+/g, ' ').trim().toLowerCase());
  const found: Partial<Record<Column, number>> = {};
  for (const [column, pattern] of Object.entries(COLUMNS) as [Column, RegExp][]) {
    const at = lower.findIndex((h) => pattern.test(h));
    if (at >= 0) found[column] = at;
  }
  return found;
}

export function readNSEPageTables(tables: NSEPageTable[], now: Date = new Date()): NSEPageReading {
  const oldestClose = istDateIso(new Date(now.getTime() - CLOSED_DAYS_KEPT * 86_400_000));
  const ipos = new Map<string, ScrapedIPO>();
  const brokenRows = new Set<string>();
  let issueTables = 0;

  for (const table of tables) {
    const at = findColumns(table.headers);
    if (at.companyName === undefined || at.issueStartDate === undefined || at.issueEndDate === undefined) continue;
    issueTables++;
    const lastNeeded = Math.max(at.companyName, at.issueStartDate, at.issueEndDate);

    for (const cells of table.rows) {
      // A single cell is the page's "no records" line, not an issue.
      if (cells.length < 2) continue;

      const record: Partial<Record<Column, string>> = {};
      for (const [column, index] of Object.entries(at) as [Column, number][]) {
        const text = (cells[index] ?? '').trim();
        if (!BLANK.has(text.toUpperCase())) record[column] = text;
      }

      const unreadableDate = [record.issueStartDate, record.issueEndDate].find(
        (text) => text !== undefined && parseNSEDate(text) === undefined
      );
      if (cells.length <= lastNeeded || !record.companyName || unreadableDate !== undefined) {
        const why = unreadableDate !== undefined ? `date "${unreadableDate}"` : 'missing cells';
        brokenRows.add(`NSE page row unreadable (${record.companyName ?? 'no company name'}): ${why}`);
        continue;
      }

      const ipo = transformIPOData({ ...record, issueType: record.series });
      if (ipo.closeDate !== undefined && ipo.closeDate < oldestClose) continue;
      // The same row is in the page once per tab clicked.
      ipos.set(`${ipo.companyName}|${ipo.openDate ?? ''}`, ipo);
    }
  }

  return { ipos: [...ipos.values()], brokenRows: [...brokenRows], issueTables };
}
