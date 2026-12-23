/**
 * The listing price is the exchange's OPENING price on listing day, the close is shown beside it and the gain is worked
 * from the open (row E-listing-price-open). Pure: the live listing step and the stored-row repair both decide here.
 *
 * A file row counts only when it is this security (ISIN or BSE scrip code; on NSE also the trading symbol when no ISIN
 * is stored) AND it is the first trading day: BSE states previous close 0.00 and NSE states the issue price as the
 * previous close of a new listing (every one of 95 BSE and 75 NSE listed rows matched by ISIN or symbol, 23 Dec 2026).
 * The second test is what stops a wrong stored listing date from publishing a later day's open.
 */
import { listingGain } from '@ipodhan/shared/utils/listing-day';

export type Exchange = 'NSE' | 'BSE';

export interface DailyRow {
  exchange: Exchange;
  date: string;
  isin: string;
  /** BSE: the scrip code. NSE: a token, never used to match. */
  scripCode: string;
  symbol: string;
  series: string;
  open: number;
  high: number;
  low: number;
  close: number;
  prevClose: number;
  /** Shares traded; absent when the file leaves it empty. */
  volume?: number;
}

export type DailyFileRead =
  | { state: 'ok'; url: string; rows: DailyRow[] }
  | { state: 'absent' }
  | { state: 'failed'; reason: string };

export interface ListingDayIpo {
  listingDate: string;
  isin: string | null;
  bseScripCode: string | null;
  symbol: string | null;
  /** Sourced or fixed price only, never the cap of a band: an IPO can be priced below its cap. */
  issuePrice: number | null;
  listingExchanges: readonly string[] | null;
  designatedExchange: string | null;
}

export type ListingDayNone = 'no-row' | 'not-first-day' | 'own-file-unread' | 'no-issue-price' | 'implausible-gain';

export type ListingDayDecision =
  | {
      kind: 'price'; exchange: Exchange; url: string; isin: string;
      open: number; high: number; low: number; close: number;
      /** Both null while no issue price is known: the gain stays blank rather than worked from a guess. */
      issuePrice: number | null; gainPercent: number | null;
    }
  | { kind: 'none'; reason: ListingDayNone };

/** Block and institutional windows trade the same ISIN outside the market's open. */
const NOT_THE_MARKET = new Set(['BL', 'IL']);
const COLUMNS = ['TradDt', 'FinInstrmTp', 'FinInstrmId', 'ISIN', 'TckrSymb', 'SctySrs', 'OpnPric', 'HghPric', 'LwPric', 'ClsPric', 'PrvsClsgPric', 'TtlTradgVol'];

/** The equity rows of one daily file; null for anything that is not that file. */
export function parseDailyFile(text: string, exchange: Exchange): DailyRow[] | null {
  const [header = '', ...lines] = text.split(/\r?\n/);
  const names = header.split(',').map((c) => c.trim());
  const at = COLUMNS.map((c) => names.indexOf(c));
  if (at.includes(-1)) return null;
  const rows: DailyRow[] = [];
  for (const line of lines) {
    const cells = line.split(',');
    const [date, type, scripCode, isin, symbol, series, open, high, low, close, prev, volume] = at.map((i) => (cells[i] ?? '').trim());
    if (type !== 'STK' || NOT_THE_MARKET.has(series) || !isin) continue;
    rows.push({
      exchange, date, isin, scripCode, symbol, series,
      open: Number(open), high: Number(high), low: Number(low), close: Number(close), prevClose: Number(prev), ...(volume === '' ? {} : { volume: Number(volume) }),
    });
  }
  return rows;
}

const upper = (v: string | null | undefined): string => (v ?? '').trim().toUpperCase();
const paise = (v: number): number => Math.round(v * 100);

function isFirstDay(row: DailyRow, issuePrice: number | null): boolean {
  if (row.exchange === 'BSE') return row.prevClose === 0;
  return issuePrice !== null && paise(row.prevClose) === paise(issuePrice);
}

/** RHP's designated exchange, else the only listing exchange, else BSE (as `chooseRuleSet` does for a mainboard). */
export function exchangeOrder(ipo: Pick<ListingDayIpo, 'designatedExchange' | 'listingExchanges'>): [Exchange, Exchange] {
  const named = upper(ipo.designatedExchange);
  const only = ipo.listingExchanges?.length === 1 ? upper(ipo.listingExchanges[0]) : '';
  const own = named === 'NSE' || named === 'BSE' ? named : only === 'NSE' ? 'NSE' : 'BSE';
  return own === 'NSE' ? ['NSE', 'BSE'] : ['BSE', 'NSE'];
}

/** This security's rows of a file: by ISIN, or by scrip code on BSE. */
export function isSecurity(row: DailyRow, isin: string, bseScripCode: string | null): boolean {
  return (isin !== '' && row.isin === isin) || (row.exchange === 'BSE' && !!bseScripCode && row.scripCode === bseScripCode.trim());
}

function findRow(ipo: ListingDayIpo, isin: string, rows: DailyRow[]): DailyRow | undefined {
  return rows.find((r) => r.date === ipo.listingDate && isSecurity(r, isin, ipo.bseScripCode));
}

/** The ISIN to look for: stored, else read off the BSE scrip-code row, else off a first-day NSE symbol row. */
function resolveIsin(ipo: ListingDayIpo, files: Record<Exchange, DailyFileRead>): string {
  if (upper(ipo.isin)) return upper(ipo.isin);
  if (files.BSE.state === 'ok') {
    const byCode = findRow(ipo, '', files.BSE.rows);
    if (byCode) return byCode.isin;
  }
  if (files.NSE.state === 'ok' && upper(ipo.symbol)) {
    const bySymbol = files.NSE.rows.filter((r) => r.date === ipo.listingDate && upper(r.symbol) === upper(ipo.symbol) && isFirstDay(r, ipo.issuePrice));
    if (bySymbol.length === 1) return bySymbol[0].isin;
  }
  return '';
}

/** NSE's previous close on a first day is the issue price; BSE's previous close 0 for the same ISIN proves the day. */
function statedIssuePrice(ipo: ListingDayIpo, isin: string, files: Record<Exchange, DailyFileRead>): number | null {
  if (files.NSE.state !== 'ok' || files.BSE.state !== 'ok') return null;
  const bse = findRow(ipo, isin, files.BSE.rows);
  const nse = findRow(ipo, isin, files.NSE.rows);
  return bse?.prevClose === 0 && nse && nse.prevClose > 0 ? nse.prevClose : null;
}

export function decideListingDay(ipo: ListingDayIpo, files: Record<Exchange, DailyFileRead>): ListingDayDecision {
  const none = (reason: ListingDayNone): ListingDayDecision => ({ kind: 'none', reason });
  const isin = resolveIsin(ipo, files);
  const issue = statedIssuePrice(ipo, isin, files) ?? (ipo.issuePrice && ipo.issuePrice > 0 ? ipo.issuePrice : null);
  const [own, other] = exchangeOrder(ipo);
  // A failed or missing read of an exchange the IPO lists on is unknown, never "not traded there" (OD-145).
  const listsOn = (e: Exchange) => !ipo.listingExchanges?.length || ipo.listingExchanges.map(upper).includes(e);
  let reason: ListingDayNone = 'no-row';
  for (const exchange of [own, other]) {
    const file = files[exchange];
    if (file.state !== 'ok') {
      if (exchange === own && listsOn(exchange)) return none('own-file-unread');
      continue;
    }
    const row = findRow(ipo, isin, file.rows);
    if (!row || !(row.open > 0) || !(row.close > 0)) continue;
    if (!isFirstDay(row, issue)) { reason = exchange === 'NSE' && issue === null ? 'no-issue-price' : 'not-first-day'; continue; }
    const gainPercent = issue === null ? null : listingGain(row.open, issue);
    if (issue !== null && gainPercent === null) return none('implausible-gain');
    return {
      kind: 'price', exchange, url: file.url, isin: row.isin,
      open: row.open, high: row.high, low: row.low, close: row.close, issuePrice: issue, gainPercent,
    };
  }
  return none(reason);
}
