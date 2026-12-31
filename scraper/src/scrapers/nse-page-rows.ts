/**
 * The rows of NSE's own page, read when its data service fails. The page hands back only cell text; every
 * decision is made here in Node, because a function sent into the browser cannot call anything of ours.
 * Columns are found by their heading, never by position: an unrecognised column stays blank.
 * Each row goes through the same `transformIPOData` as a data-service record.
 */
import { transformIPOData, parseNSEDate, nseListRowSkipped } from './nse-api-client.js';
import { istDateIso } from '../scheduler/due-step-cycle.js';
import { parsePrintedNumber } from '../services/printed-number.js';
import type { ScrapedIPO } from '../utils/validators.js';

export interface NSEPageTable {
  headers: string[];
  rows: string[][];
}

export interface NSEPageReading {
  ipos: ScrapedIPO[];
  /** One sentence per row that could not be read. */
  brokenRows: string[];
  /** One sentence per number cell that could not be read whole and was left blank. */
  blankedCells: string[];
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

/**
 * The price cell with its grouping commas removed, or undefined when any number in it cannot be read whole:
 * `parsePriceRange` would otherwise take "Rs.1,000 to Rs.1,050" as 0 to 1.
 */
function plainPrice(text: string): string | undefined {
  let unreadable = false;
  const plain = text.replace(/\d(?:[\d,]*\d)?(?:\.\d+)?/g, (printed) => {
    const { value } = parsePrintedNumber(printed);
    if (value === null) unreadable = true;
    return value ?? printed;
  });
  // A comma still touching a digit means a number was split, e.g. "1, 000".
  return unreadable || /\d\s*,|,\s*\d/.test(plain) ? undefined : plain;
}

export function readNSEPageTables(tables: NSEPageTable[], now: Date = new Date()): NSEPageReading {
  const oldestClose = istDateIso(new Date(now.getTime() - CLOSED_DAYS_KEPT * 86_400_000));
  const ipos = new Map<string, ScrapedIPO>();
  const brokenRows = new Set<string>();
  const blankedCells = new Set<string>();
  const unknownTypeRows = new Set<string>();
  let rowsRead = 0;
  let issueTables = 0;

  for (const table of tables) {
    const at = findColumns(table.headers);
    if (at.companyName === undefined || at.issueStartDate === undefined || at.issueEndDate === undefined) continue;
    issueTables++;
    const lastNeeded = Math.max(at.companyName, at.issueStartDate, at.issueEndDate);

    for (const cells of table.rows) {
      // A single cell is the page's "no records" line, not an issue.
      if (cells.length < 2) continue;

      const cell = (column: Column) => (at[column] === undefined ? undefined : cells[at[column] as number]?.trim());
      // Before anything else is judged: a row we do not read cannot make the reading fail.
      const skip = nseListRowSkipped({ companyName: cell('companyName'), series: cell('series'), issueType: cell('series') });
      if (skip === 'unknown') {
        unknownTypeRows.add(`NSE page row of unreadable type (${cell('companyName') ?? 'no company name'}): "${cell('series') ?? ''}"`);
      }
      if (skip) continue;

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

      const blanked: string[] = [];
      const readNumber = (column: 'issuePrice' | 'noOfSharesOffered', label: string, read: (text: string) => string | undefined) => {
        const text = record[column];
        if (text === undefined) return;
        record[column] = read(text);
        if (record[column] === undefined) blanked.push(`NSE page number unreadable (${record.companyName}): ${label} "${text}"`);
      };
      readNumber('issuePrice', 'price', plainPrice);
      readNumber('noOfSharesOffered', 'shares offered', (text) => parsePrintedNumber(text).value ?? undefined);

      const ipo = transformIPOData({ ...record, issueType: record.series });
      rowsRead++;
      if (ipo.closeDate !== undefined && ipo.closeDate < oldestClose) continue;
      for (const reason of blanked) blankedCells.add(reason);
      // The same row is in the page once per tab clicked.
      ipos.set(`${ipo.companyName}|${ipo.openDate ?? ''}`, ipo);
    }
  }

  // With nothing read, rows we could not type are a failed reading, not a day with no issues.
  if (rowsRead === 0) for (const reason of unknownTypeRows) brokenRows.add(reason);

  return { ipos: [...ipos.values()], brokenRows: [...brokenRows], blankedCells: [...blankedCells], issueTables };
}
