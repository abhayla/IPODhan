/**
 * The listing price is the exchange's OPENING price on listing day, the close is shown beside it and the gain is worked
 * from the open (row E-listing-price-open). Pure: the live listing step and the stored-row repair both decide here.
 *
 * A file row counts only when it is this security (ISIN or BSE scrip code; on NSE also the trading symbol when no ISIN
 * is stored) AND it is the first trading day: BSE states previous close 0.00 and NSE states the issue price as the
 * previous close of a new listing (every one of 95 BSE and 75 NSE listed rows matched by ISIN or symbol, 23 Dec 2026).
 * The second test is what stops a wrong stored listing date from publishing a later day's open.
 *
 * Both exchanges shorten names (row E-sagar-listing-price-missing): BSE cuts ours at 30 characters, which still counts
 * on the listing day's first-day rows; NSE abbreviates, so there only the trading symbol and the previous close count.
 */
import { listingGain } from '@ipodhan/shared/utils/listing-day';
import { nameSimilarity } from '@ipodhan/shared/write-path';

export type Exchange = 'NSE' | 'BSE';

export interface DailyRow {
  exchange: Exchange;
  date: string;
  isin: string;
  /** BSE: the scrip code. NSE: a token, never used to match. */
  scripCode: string;
  symbol: string;
  series: string;
  /** The security's name; the files before July 2024 print only a short code, so they have none. */
  name?: string;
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
  companyName?: string;
  listingDate: string;
  isin: string | null;
  bseScripCode: string | null;
  symbol: string | null;
  /** Sourced or fixed price only, never the cap of a band: an IPO can be priced below its cap. */
  issuePrice: number | null;
  /** The price band: a previous close outside it is not the issue price. */
  priceBandMin?: number | null;
  priceBandMax?: number | null;
  listingExchanges: readonly string[] | null;
  designatedExchange: string | null;
  /** The cut name proves nothing: another company of ours reads the same, or the date itself is being searched for. */
  cutNameShared?: boolean;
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
/** As the identity fill: an exchange name proves a key only when it is the same name. */
export const SAME_NAME = 0.97;
/** BSE prints at most this many characters of a security's name. */
export const BSE_NAME_WIDTH = 30;
const COLUMNS = ['TradDt', 'FinInstrmTp', 'FinInstrmId', 'ISIN', 'TckrSymb', 'SctySrs', 'OpnPric', 'HghPric', 'LwPric', 'ClsPric', 'PrvsClsgPric', 'TtlTradgVol'];

/** "31-Dec-21" (BSE) and "31-DEC-2021" (NSE) of the old files, as an ISO day. */
function isoDay(text: string): string {
  const [day = '', month = '', year = ''] = text.split('-');
  const m = 'JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC'.indexOf(month.toUpperCase()) / 3 + 1;
  return `${year.length === 2 ? `20${year}` : year}-${String(m).padStart(2, '0')}-${day.padStart(2, '0')}`;
}

/** The old files (up to July 2024) name their columns differently; BSE marks equity with SC_TYPE Q. */
function parseOldDailyFile(names: string[], lines: string[], exchange: Exchange): DailyRow[] | null {
  const wanted = exchange === 'BSE'
    ? ['TRADING_DATE', 'ISIN_CODE', 'SC_CODE', 'SC_NAME', 'SC_GROUP', 'OPEN', 'HIGH', 'LOW', 'CLOSE', 'PREVCLOSE', 'NO_OF_SHRS', 'SC_TYPE']
    : ['TIMESTAMP', 'ISIN', 'SYMBOL', 'SYMBOL', 'SERIES', 'OPEN', 'HIGH', 'LOW', 'CLOSE', 'PREVCLOSE', 'TOTTRDQTY'];
  const at = wanted.map((c) => names.indexOf(c));
  if (at.includes(-1)) return null;
  const rows: DailyRow[] = [];
  for (const line of lines) {
    const cells = line.split(',');
    const [date, isin, code, symbol, series, open, high, low, close, prev, volume, type] = at.map((i) => (cells[i] ?? '').trim());
    if (!isin || NOT_THE_MARKET.has(series) || (exchange === 'BSE' && type !== 'Q')) continue;
    rows.push({
      exchange, date: isoDay(date), isin, scripCode: exchange === 'BSE' ? code : '', symbol, series,
      open: Number(open), high: Number(high), low: Number(low), close: Number(close), prevClose: Number(prev), ...(volume === '' ? {} : { volume: Number(volume) }),
    });
  }
  return rows;
}

/** The equity rows of one daily file; null for anything that is not that file. */
export function parseDailyFile(text: string, exchange: Exchange): DailyRow[] | null {
  const [header = '', ...lines] = text.split(/\r?\n/);
  const names = header.split(',').map((c) => c.trim());
  const at = COLUMNS.map((c) => names.indexOf(c));
  if (at.includes(-1)) return parseOldDailyFile(names, lines, exchange);
  const nameAt = names.indexOf('FinInstrmNm');
  const rows: DailyRow[] = [];
  for (const line of lines) {
    const cells = line.split(',');
    const [date, type, scripCode, isin, symbol, series, open, high, low, close, prev, volume] = at.map((i) => (cells[i] ?? '').trim());
    if (type !== 'STK' || NOT_THE_MARKET.has(series) || !isin) continue;
    rows.push({
      exchange, date, isin, scripCode, symbol, series, ...(nameAt < 0 ? {} : { name: (cells[nameAt] ?? '').trim() }),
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

/**
 * RHP's designated exchange when the IPO lists on it, else the only listing exchange, else BSE (as `chooseRuleSet`
 * does for a mainboard).
 */
export function exchangeOrder(ipo: Pick<ListingDayIpo, 'designatedExchange' | 'listingExchanges'>): [Exchange, Exchange] {
  const named = upper(ipo.designatedExchange);
  const only = ipo.listingExchanges?.length === 1 ? upper(ipo.listingExchanges[0]) : '';
  const listed = !ipo.listingExchanges?.length || ipo.listingExchanges.map(upper).includes(named);
  const own = listed && (named === 'NSE' || named === 'BSE') ? named : only === 'NSE' ? 'NSE' : 'BSE';
  return own === 'NSE' ? ['NSE', 'BSE'] : ['BSE', 'NSE'];
}

/** Nothing stored means it may be on either exchange. */
export const listsOn = (ipo: Pick<ListingDayIpo, 'listingExchanges'>, exchange: Exchange): boolean =>
  !ipo.listingExchanges?.length || ipo.listingExchanges.map(upper).includes(exchange);

/** This security's rows of a file: by ISIN, or by scrip code on BSE. */
export function isSecurity(row: DailyRow, isin: string, bseScripCode: string | null): boolean {
  return (isin !== '' && row.isin === isin) || (row.exchange === 'BSE' && !!bseScripCode && row.scripCode === bseScripCode.trim());
}

function findRow(ipo: ListingDayIpo, isin: string, rows: DailyRow[]): DailyRow | undefined {
  return rows.find((r) => r.date === ipo.listingDate && isSecurity(r, isin, ipo.bseScripCode));
}

const flatName = (name: string): string => name.toLowerCase().replace(/\s+/g, ' ').trim();
/** The name as BSE would print it: exchanges add "Limited", which our record often leaves out. */
const cutName = (name: string): string => `${flatName(name).replace(/ (limited|ltd\.?)$/, '')} limited`.slice(0, BSE_NAME_WIDTH);

/** BSE cut this name: it is at the printed width (one less when the cut fell on a space) and lost its "Limited". */
export const isShortened = (row: DailyRow): boolean => !!row.name && row.name.length >= BSE_NAME_WIDTH - 1 && !/ (limited|ltd\.?)$/i.test(row.name);

const readsSame = (ipo: ListingDayIpo, row: DailyRow): boolean => nameSimilarity(ipo.companyName, row.name) >= SAME_NAME;

/**
 * A shortened name reads as ours (equal to our cut, never a prefix, or still the same name) and nothing stored
 * contradicts it. A high similarity is no proof: one lost letter still passes SAME_NAME.
 */
function readsAsShortened(ipo: ListingDayIpo, row: DailyRow): boolean {
  if (row.exchange !== 'BSE' || !row.name || !isShortened(row) || ipo.cutNameShared) return false;
  if (cutName(ipo.companyName ?? '').trim() !== flatName(row.name) && !readsSame(ipo, row)) return false;
  return !upper(ipo.symbol) || upper(ipo.symbol) === upper(row.symbol);
}

/**
 * What a shortened name stands on. `banded`: NSE's row of this security states a previous close (the issue price)
 * inside our band. `unbanded` and `no-nse-row`: NSE's file is read but cannot add that second proof. The price step
 * accepts those two; the permanent exchange code of an NSE listing (listing-debut-key.ts) does not.
 */
export type CutNameProof = 'not-this-name' | 'band-contradicts' | 'nse-unread' | 'no-nse-row' | 'unbanded' | 'banded';

export function cutNameProof(ipo: ListingDayIpo, row: DailyRow, files: Record<Exchange, DailyFileRead>): CutNameProof {
  if (!readsAsShortened(ipo, row)) return 'not-this-name';
  if (files.NSE.state !== 'ok') return 'nse-unread';
  const nse = findRow({ ...ipo, bseScripCode: null }, row.isin, files.NSE.rows);
  if (!nse) return 'no-nse-row';
  if (!(Number(ipo.priceBandMin) > 0 && Number(ipo.priceBandMax) > 0)) return 'unbanded';
  return issueFromPreviousClose(nse.prevClose, ipo) === null ? 'band-contradicts' : 'banded';
}

function isCutName(ipo: ListingDayIpo, row: DailyRow, files: Record<Exchange, DailyFileRead>): boolean {
  const proof = cutNameProof(ipo, row, files);
  // Unread is unknown, never "no NSE row": the band cannot be checked yet, so a later run tries again.
  if (proof === 'nse-unread') return !listsOn(ipo, 'NSE');
  return proof !== 'not-this-name' && proof !== 'band-contradicts';
}

/** A first-day BSE row reads as this IPO's shortened name, and NSE cannot yet say whether it is. */
function cutNameAwaitsNse(ipo: ListingDayIpo, files: Record<Exchange, DailyFileRead>): boolean {
  if (files.NSE.state === 'ok' || files.BSE.state !== 'ok' || !listsOn(ipo, 'NSE')) return false;
  return files.BSE.rows.some((r) => r.date === ipo.listingDate && isFirstDay(r, ipo.issuePrice) && readsAsShortened(ipo, r));
}

/** Ids of the companies whose names read the same at BSE's width. */
export function sharedCutNames(companies: ReadonlyArray<{ id: string; companyName: string }>): Set<string> {
  const byCut = new Map<string, string[]>();
  for (const c of companies) {
    const key = cutName(c.companyName);
    byCut.set(key, [...(byCut.get(key) ?? []), c.id]);
  }
  return new Set([...byCut.values()].filter((ids) => ids.length > 1).flat());
}

/**
 * A listing no identity source has yet (row E-listing-price-open): its name AND the first trading day, together. Only
 * a security whose first day is this one is looked at, so a name alone never joins two records (OD-69).
 */
function firstDayIsinByName(ipo: ListingDayIpo, files: Record<Exchange, DailyFileRead>): string {
  if (!ipo.companyName || ipo.bseScripCode) return '';
  const isins = new Set<string>();
  for (const file of [files.BSE, files.NSE]) {
    if (file.state !== 'ok') continue;
    for (const row of file.rows) {
      if (row.date !== ipo.listingDate || !isFirstDay(row, ipo.issuePrice)) continue;
      const named = row.exchange === 'BSE' && isShortened(row) ? isCutName(ipo, row, files) : readsSame(ipo, row);
      if (named) isins.add(row.isin);
    }
  }
  return isins.size === 1 ? [...isins][0] : '';
}

/** The ISIN to look for: stored, else read off the BSE scrip-code row, else a first-day NSE symbol row or name. */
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
  return firstDayIsinByName(ipo, files);
}

/** NSE's previous close on a first day is the issue price; BSE's previous close 0 for the same ISIN proves the day. */
function statedIssuePrice(ipo: ListingDayIpo, isin: string, files: Record<Exchange, DailyFileRead>): number | null {
  if (files.NSE.state !== 'ok' || files.BSE.state !== 'ok') return null;
  const bse = findRow(ipo, isin, files.BSE.rows);
  const nse = findRow(ipo, isin, files.NSE.rows);
  return bse?.prevClose === 0 && nse && nse.prevClose > 0 ? nse.prevClose : null;
}

/** NSE states the issue price as the previous close of a new listing; the band bounds what may be read as one. */
export function issueFromPreviousClose(prevClose: number, ipo: Pick<ListingDayIpo, 'priceBandMin' | 'priceBandMax'>): number | null {
  const min = Number(ipo.priceBandMin);
  const max = Number(ipo.priceBandMax);
  return min > 0 && max > 0 && paise(prevClose) >= paise(min) && paise(prevClose) <= paise(max) ? prevClose : null;
}

export interface SecurityKeys {
  isin: string | null;
  bseScripCode: string | null;
  symbol: string | null;
}

export function holdsSecurity(rows: DailyRow[], keys: SecurityKeys): boolean {
  const isin = upper(keys.isin);
  const symbol = upper(keys.symbol);
  return rows.some((r) => isSecurity(r, isin, keys.bseScripCode) || (r.exchange === 'NSE' && !!symbol && upper(r.symbol) === symbol));
}

export function decideListingDay(ipo: ListingDayIpo, files: Record<Exchange, DailyFileRead>): ListingDayDecision {
  const none = (reason: ListingDayNone): ListingDayDecision => ({ kind: 'none', reason });
  const isin = resolveIsin(ipo, files);
  // Not "no-row": that would send the step looking for a later first day and could move a correct listing date.
  if (!isin && cutNameAwaitsNse(ipo, files)) return none('own-file-unread');
  const issue = statedIssuePrice(ipo, isin, files) ?? (ipo.issuePrice && ipo.issuePrice > 0 ? ipo.issuePrice : null);
  const [own, other] = exchangeOrder(ipo);
  // A failed or missing read of an exchange the IPO lists on is unknown, never "not traded there" (OD-145).
  let reason: ListingDayNone = 'no-row';
  for (const exchange of [own, other]) {
    const file = files[exchange];
    if (file.state !== 'ok') {
      if (exchange === own && listsOn(ipo, exchange)) return none('own-file-unread');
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
