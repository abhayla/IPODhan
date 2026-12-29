/**
 * Listing day, before the daily file (D216, requirement 1.11): the listing price is read at 10:15 and the closing
 * price at 16:00 from the IPO's own exchange, and tried again until the daily file arrives. A value the exchange does
 * not state stays blank; the last traded price is never read as the closing price.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { exchangeOrder, issueFromPreviousClose, type DailyFileRead, type Exchange } from '../services/listing-day-price.js';
import { notTradedBefore, type ListingDayCandidate } from './listing-day-price-step.js';
import { classifyNseSeriesAnswer, readBsePrice, readNsePrice, type BseRawFetch, type NseRawFetch } from './post-listing-quote.js';

export const OPEN_READ_IST_MINUTES = 10 * 60 + 15;
export const CLOSE_READ_IST_MINUTES = 16 * 60;

export const istMinutes = (now: Date): number => {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
};

export interface DayFigures {
  exchange: Exchange;
  /** Where the figures were read. */
  url: string;
  open: number | null;
  /** The exchange's own closing price field; null while it states none. */
  close: number | null;
  previousClose: number | null;
  isin: string | null;
  asOf: Date;
}

export type DayFiguresRead = { kind: 'figures'; figures: DayFigures } | { kind: 'none'; reason: string };

const positive = (v: unknown): number | null => {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};

export async function readNseDayFigures(symbol: string, segment: string | null | undefined, fetchRaw: NseRawFetch): Promise<DayFiguresRead> {
  let body = '';
  const quote = await readNsePrice(symbol, segment, {
    fetchRaw: async (s, series) => {
      const res = await fetchRaw(s, series);
      if (classifyNseSeriesAnswer(res).kind === 'price') body = res.body;
      return res;
    },
  });
  if (quote.kind !== 'price') return { kind: 'none', reason: quote.detail };
  const meta = JSON.parse(body).equityResponse[0].metaData ?? {};
  return {
    kind: 'figures',
    figures: {
      exchange: 'NSE', url: `https://www.nseindia.com/get-quotes/equity?symbol=${encodeURIComponent(symbol)}`,
      open: positive(meta.open), close: positive(meta.closePrice), previousClose: positive(meta.previousClose),
      isin: quote.isin ?? null, asOf: quote.asOf,
    },
  };
}

/** BSE's quote header states no closing price, so the close waits for the daily file. */
export async function readBseDayFigures(scripCode: string, fetchRaw: BseRawFetch): Promise<DayFiguresRead> {
  let body = '';
  const quote = await readBsePrice(scripCode, {
    fetchRaw: async (url) => {
      const res = await fetchRaw(url);
      body = res.body;
      return res;
    },
  });
  if (quote.kind !== 'price') return { kind: 'none', reason: quote.detail };
  const header = JSON.parse(body).Header ?? {};
  return {
    kind: 'figures',
    figures: {
      exchange: 'BSE', url: `https://www.bseindia.com/stockreach/stockreach.aspx?scripcd=${encodeURIComponent(scripCode)}`,
      open: positive(header.Open), close: null, previousClose: positive(header.PrevClose), isin: null, asOf: quote.asOf,
    },
  };
}

/** One download per exchange and day in a run: the first-day proof asks for the same files for every IPO. */
export function oncePerFile(fetchFile: (exchange: Exchange, isoDay: string) => Promise<DailyFileRead>) {
  const reads = new Map<string, Promise<DailyFileRead>>();
  return (exchange: Exchange, isoDay: string): Promise<DailyFileRead> => {
    const key = `${exchange}:${isoDay}`;
    let read = reads.get(key);
    if (!read) {
      read = fetchFile(exchange, isoDay);
      reads.set(key, read);
      read.catch(() => reads.delete(key));
    }
    return read;
  };
}

export interface ListingDayQuoteWrite {
  exchange: Exchange;
  url: string;
  open: number;
  close: number | null;
  /** Stored, or stated by NSE as the previous close; null = the gain stays blank. */
  issuePrice: number | null;
}

export interface ListingDayQuoteDeps {
  now: Date;
  readNse: (symbol: string, segment: string | null) => Promise<DayFiguresRead>;
  readBse: (scripCode: string) => Promise<DayFiguresRead>;
  /** ISIN -> BSE scrip code from BSE's active list; called only when a code is not stored. */
  bseScripCode: (isin: string) => Promise<string | null>;
  fetchFile: (exchange: Exchange, isoDay: string) => Promise<DailyFileRead>;
  write: (candidate: ListingDayCandidate, figures: ListingDayQuoteWrite) => Promise<{ open: boolean; close: boolean }>;
}

export interface ListingDayQuoteSummary {
  candidates: number;
  written: string[];
  /** "slug: reason" for each IPO that stays blank this time. */
  blank: string[];
  failed: string[];
}

/** IPOs listing today whose listing price, or closing price from 16:00, is still blank and not an admin's. */
export function selectQuoteCandidates(rows: ListingDayCandidate[], now: Date): ListingDayCandidate[] {
  const today = istDayIso(now);
  const minutes = istMinutes(now);
  if (minutes < OPEN_READ_IST_MINUTES) return [];
  return rows.filter((c) => {
    if (c.offeringType !== 'IPO' || c.listingDate !== today || c.hidden || c.ipoLocked || c.adminHeld) return false;
    if (c.storedSource === 'MANUAL' && Number(c.storedListingPrice) > 0) return false;
    return !(Number(c.storedOpen) > 0) || (minutes >= CLOSE_READ_IST_MINUTES && !(Number(c.storedClose) > 0));
  });
}

type Proven = { ok: true; issuePrice: number | null } | { ok: false; reason: string };

/** A quote is this IPO's listing-day quote only when it is this security, of today, on its first day. */
async function proveQuote(c: ListingDayCandidate, f: DayFigures, deps: ListingDayQuoteDeps): Promise<Proven> {
  const today = istDayIso(deps.now);
  if (istDayIso(f.asOf) !== today) return { ok: false, reason: `quote is dated ${istDayIso(f.asOf)}, not today` };
  if (c.isin && f.isin && c.isin !== f.isin) return { ok: false, reason: `ISIN mismatch: stored ${c.isin}, answered ${f.isin}` };
  const stored = Number(c.issuePrice) > 0 ? Number(c.issuePrice) : null;
  if (f.exchange === 'NSE' && stored !== null) {
    return f.previousClose === stored ? { ok: true, issuePrice: stored } : { ok: false, reason: `previous close ${f.previousClose} is not the issue price ${stored}` };
  }
  const issuePrice = stored ?? (f.exchange === 'NSE' && f.previousClose !== null ? issueFromPreviousClose(f.previousClose, c) : null);
  if (f.exchange === 'NSE' && issuePrice === null) return { ok: false, reason: `previous close ${f.previousClose} is not inside the price band` };
  const first = await notTradedBefore({ isin: c.isin ?? f.isin, bseScripCode: c.bseScripCode, symbol: c.symbol }, c.closeDate, today, deps.fetchFile);
  return first ? { ok: true, issuePrice } : { ok: false, reason: 'the daily files do not prove today is the first trading day' };
}

export async function runListingDayQuotes(candidates: ListingDayCandidate[], deps: ListingDayQuoteDeps): Promise<ListingDayQuoteSummary> {
  const summary: ListingDayQuoteSummary = { candidates: candidates.length, written: [], blank: [], failed: [] };
  const closeDue = istMinutes(deps.now) >= CLOSE_READ_IST_MINUTES;
  for (const c of candidates) {
    try {
      const exchange = exchangeOrder(c)[0];
      let read: DayFiguresRead;
      if (exchange === 'NSE') {
        read = c.symbol ? await deps.readNse(c.symbol, c.segment ?? null) : { kind: 'none', reason: 'no NSE symbol stored' };
      } else {
        const code = c.bseScripCode ?? (c.isin ? await deps.bseScripCode(c.isin) : null);
        read = code ? await deps.readBse(code) : { kind: 'none', reason: 'no BSE scrip code' };
      }
      if (read.kind === 'none') {
        summary.blank.push(`${c.slug}: ${read.reason}`);
        continue;
      }
      const figures = read.figures;
      if (figures.open === null) {
        summary.blank.push(`${c.slug}: ${exchange} states no opening price yet`);
        continue;
      }
      const proven = await proveQuote(c, figures, deps);
      if (proven.ok === false) {
        summary.blank.push(`${c.slug}: ${proven.reason}`);
        continue;
      }
      const close = closeDue ? figures.close : null;
      const written = await deps.write(c, { exchange, url: figures.url, open: figures.open, close, issuePrice: proven.issuePrice });
      if (written.open || written.close) summary.written.push(c.slug);
      if (closeDue && close === null) summary.blank.push(`${c.slug}: ${exchange} states no closing price; waiting for the daily file`);
    } catch (error) {
      const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
      summary.failed.push(`${c.slug}: ${error instanceof Error ? error.message : String(error)}${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : ''}`);
    }
  }
  return summary;
}
