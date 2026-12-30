/**
 * Listing day open and close from the exchanges' daily files (row E-listing-price-open). The live listing step reads
 * recent listings until the daily file of their own exchange has confirmed open and close (row W1-10, D216): a price
 * read earlier in the day is replaced where the file differs. The repair tool runs the same loop with no window.
 *
 * The same loop corrects the listing date: when the stored day is not the security's first trading day in the files, the
 * first day after the close wins (row E-listing-date-hannah). Before a first day is traded, the stored date stands.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { decideListingDay, exchangeOrder, holdsSecurity, isSecurity, issueFromPreviousClose, type SecurityKeys, type DailyFileRead, type Exchange, type ListingDayDecision, type ListingDayIpo, type ListingDayNone } from '../services/listing-day-price.js';

/** Days a recent listing is retried by the live step; an older row is the repair's. */
export const LIVE_WINDOW_DAYS = 45;
/** A first trading day is looked for only this many days after the close (listing is T+3 working days). */
const FIRST_DAY_SEARCH_DAYS = 30;

export interface ListingDayCandidate extends ListingDayIpo {
  id: string;
  slug: string;
  companyName: string;
  offeringType: string;
  segment?: string | null;
  /** A hidden IPO is not read: nothing may be written on it (§9.2 item 23). */
  hidden?: boolean;
  storedSource: string | null;
  storedListingPrice: number | null;
  storedOpen: string | null;
  /** An admin set or emptied the listing price: only the own exchange's daily file replaces it (D233). */
  adminHeld?: boolean;
  /** An admin locked the IPO: the daily file writes its listing price and its blank day figures, nothing else (D233). */
  ipoLocked?: boolean;
  storedClose?: string | null;
  storedHigh?: string | null;
  storedLow?: string | null;
  /** The exchange whose daily file wrote the stored listing price; null when no daily file has. */
  fileConfirmedBy?: string | null;
  /** The stored close was saved by a read other than a daily file (or an admin). */
  closeUnconfirmed?: boolean;
  openSource?: string | null;
  closeSource?: string | null;
  closeDate?: string | null;
  /** An admin set, emptied or locked the listing date: the daily files never move it. */
  dateHeld?: boolean;
  /** The stored date this run is replacing with the first trading day. */
  movedFrom?: string;
}

export interface ListingDayWritten {
  open: boolean;
  close: boolean;
}

export type ListingDayPrice = Extract<ListingDayDecision, { kind: 'price' }>;

export interface ListingDayStepDeps {
  fetchFile: (exchange: Exchange, isoDay: string) => Promise<DailyFileRead>;
  /** Says which figures now hold the file's values; nothing returned means both (a dry run). */
  write: (candidate: ListingDayCandidate, price: ListingDayPrice) => Promise<ListingDayWritten | void>;
  /** IST calendar day; no first trading day is looked for after it. */
  today?: string;
}

export interface ListingDaySummary {
  candidates: number;
  written: string[];
  /** "slug stored -> first trading day" for each listing date the files corrected. */
  moved: string[];
  /** "slug open a -> b, close c -> d (EXCHANGE)" for each stored figure the daily file replaced. */
  changed: string[];
  /** Slugs left as stored because only the other exchange's file had a row. */
  otherExchange: string[];
  /** Slugs that stay blank, per reason. */
  none: Partial<Record<ListingDayNone, string[]>>;
  failed: string[];
  /** File reads that failed (not merely absent), with their cause. */
  fileErrors: string[];
}

/** Null while neither a designated nor a listing exchange is stored: either file may then confirm. */
const statedOwnExchange = (c: ListingDayCandidate): Exchange | null =>
  c.designatedExchange || c.listingExchanges?.length ? exchangeOrder(c)[0] : null;

function awaitsDailyFile(c: ListingDayCandidate): boolean {
  const own = statedOwnExchange(c);
  const priceConfirmed = !!c.fileConfirmedBy && (!own || c.fileConfirmedBy === own) && Number(c.storedOpen) > 0;
  // A blank close is read again: a write may have failed after the price was saved.
  const closeBlank = !(Number(c.storedClose) > 0);
  // A lock protects stored values, not blanks.
  if (c.ipoLocked) return !priceConfirmed || closeBlank || !(Number(c.storedHigh) > 0) || !(Number(c.storedLow) > 0);
  if (c.adminHeld) return !priceConfirmed || closeBlank || !!c.closeUnconfirmed;
  if (c.storedSource === 'MANUAL' && Number(c.storedListingPrice) > 0 && !c.fileConfirmedBy) return false;
  return !priceConfirmed || closeBlank || !!c.closeUnconfirmed;
}

/** A stored figure is replaced only by the own exchange's file; a blank one may be filled from either. */
function replacesFromOtherExchange(c: ListingDayCandidate, price: ListingDayPrice): boolean {
  const own = statedOwnExchange(c);
  const storedPrice = Number(c.storedOpen) > 0 || (!!c.ipoLocked && Number(c.storedListingPrice) > 0);
  return !!own && price.exchange !== own && (!!c.adminHeld || storedPrice);
}

function changeLine(c: ListingDayCandidate, price: ListingDayPrice, written: ListingDayWritten): string | null {
  const storedPrice = Number(c.storedOpen) > 0 ? c.storedOpen : c.adminHeld || c.ipoLocked ? c.storedListingPrice : null;
  const parts = ([['open', storedPrice, price.open, written.open], ['close', c.storedClose, price.close, written.close]] as const)
    .filter(([, stored, value, saved]) => saved && Number(stored) > 0 && Number(stored) !== value)
    .map(([name, stored, value]) => `${name} ${Number(stored)} -> ${value}`);
  return parts.length > 0 ? `${c.slug} ${parts.join(', ')} (${price.exchange})` : null;
}

/**
 * `windowDays` null = every listed date (repair). A row an admin holds or locked is read until its own exchange's file
 * has confirmed the listing price (D233).
 */
export function selectListingDayCandidates(rows: ListingDayCandidate[], today: string, windowDays: number | null): ListingDayCandidate[] {
  const from = windowDays === null ? '' : new Date(Date.parse(`${today}T00:00:00Z`) - windowDays * 86_400_000).toISOString().slice(0, 10);
  return rows.filter(
    (r) => r.offeringType === 'IPO' && !r.hidden && !!r.listingDate && r.listingDate <= today && r.listingDate >= from &&
      awaitsDailyFile(r)
  );
}

const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Neither exchange published a file: a weekend or holiday (or a day not published yet). */
const noSession = (files: Record<Exchange, DailyFileRead>): boolean => files.NSE.state === 'absent' && files.BSE.state === 'absent';

/**
 * True only when no session between the close and `day` traded this security: every file in between was read or was
 * never published, at least one session was read, and none holds it. This proves `day` is its first day.
 */
export async function notTradedBefore(
  keys: SecurityKeys,
  closeDate: string | null | undefined,
  day: string,
  read: (exchange: Exchange, day: string) => Promise<DailyFileRead>
): Promise<boolean> {
  if (!closeDate || !(keys.isin || keys.symbol || keys.bseScripCode)) return false;
  let sessions = 0;
  for (let d = addDays(closeDate, 1); d < day; d = addDays(d, 1)) {
    const files = [await read('NSE', d), await read('BSE', d)];
    if (files.some((f) => f.state === 'failed' || (f.state === 'ok' && holdsSecurity(f.rows, keys)))) return false;
    if (files.some((f) => f.state === 'ok')) sessions++;
  }
  return sessions > 0;
}

/** An NSE-only listing whose issue price is not stored: NSE states it, once the first day is proven another way. */
async function decideByPreviousClose(
  c: ListingDayCandidate,
  files: Record<Exchange, DailyFileRead>,
  read: (exchange: Exchange, day: string) => Promise<DailyFileRead>
): Promise<ListingDayPrice | null> {
  if (files.NSE.state !== 'ok') return null;
  const symbol = (c.symbol ?? '').trim().toUpperCase();
  const row = files.NSE.rows.find(
    (r) => r.date === c.listingDate && (isSecurity(r, (c.isin ?? '').trim().toUpperCase(), null) || (!c.isin && !!symbol && r.symbol.toUpperCase() === symbol))
  );
  const issuePrice = row ? issueFromPreviousClose(row.prevClose, c) : null;
  if (!row || issuePrice === null) return null;
  if (!(await notTradedBefore({ isin: row.isin, bseScripCode: c.bseScripCode, symbol: row.symbol }, c.closeDate, c.listingDate, read))) return null;
  const decision = decideListingDay({ ...c, issuePrice }, files);
  return decision.kind === 'price' ? decision : null;
}

/**
 * The first day after the close that either file holds this security, when that row is proven to be its first day.
 * Walks forward, so any unread file on the way makes the answer unknown.
 */
async function findFirstTradingDay(
  c: ListingDayCandidate,
  today: string,
  read: (exchange: Exchange, day: string) => Promise<DailyFileRead>
): Promise<{ day: string; price: ListingDayPrice } | null> {
  if (c.dateHeld || !c.closeDate) return null;
  for (let n = 1; n <= FIRST_DAY_SEARCH_DAYS; n++) {
    const day = addDays(c.closeDate, n);
    if (day > today) return null;
    const files = { NSE: await read('NSE', day), BSE: await read('BSE', day) };
    if (files.NSE.state === 'failed' || files.BSE.state === 'failed') return null;
    if (noSession(files)) continue;
    // With the date unproven a cut name has no second proof, so it never moves a date.
    const decision = decideListingDay({ ...c, listingDate: day, cutNameShared: true }, files);
    if (decision.kind === 'price') return { day, price: decision };
    if (decision.reason !== 'no-row') return null;
  }
  return null;
}

export async function runListingDayPrices(candidates: ListingDayCandidate[], deps: ListingDayStepDeps): Promise<ListingDaySummary> {
  const summary: ListingDaySummary = { candidates: candidates.length, written: [], moved: [], changed: [], otherExchange: [], none: {}, failed: [], fileErrors: [] };
  const today = deps.today ?? istDayIso();
  const files = new Map<string, Promise<DailyFileRead>>();
  const read = (exchange: Exchange, day: string): Promise<DailyFileRead> => {
    const key = `${exchange} ${day}`;
    let file = files.get(key);
    if (!file) {
      file = deps.fetchFile(exchange, day).then((f) => {
        if (f.state === 'failed') summary.fileErrors.push(f.reason);
        return f;
      });
      files.set(key, file);
    }
    return file;
  };
  const save = async (c: ListingDayCandidate, price: ListingDayPrice): Promise<boolean> => {
    if (replacesFromOtherExchange(c, price)) {
      summary.otherExchange.push(c.slug);
      return false;
    }
    const written = ((await deps.write(c, price)) as ListingDayWritten | undefined) ?? { open: true, close: true };
    if (!written.open && !written.close) return true;
    summary.written.push(c.slug);
    const change = changeLine(c, price, written);
    if (change) summary.changed.push(change);
    return true;
  };
  for (const c of candidates) {
    try {
      const stored = { NSE: await read('NSE', c.listingDate), BSE: await read('BSE', c.listingDate) };
      const decision = decideListingDay(c, stored);
      if (decision.kind === 'price') {
        await save(c, decision);
        continue;
      }
      // With no issue price an NSE row is not yet provably a first day, so it can read as "no-row" too.
      const unpriced = decision.reason === 'no-issue-price' || (decision.reason === 'no-row' && !c.issuePrice);
      const proven = unpriced ? await decideByPreviousClose(c, stored, read) : null;
      if (proven) {
        await save(c, proven);
        continue;
      }
      const wrongDay = noSession(stored) || decision.reason === 'no-row' || decision.reason === 'not-first-day';
      const first = wrongDay ? await findFirstTradingDay(c, today, read) : null;
      if (!first) {
        (summary.none[decision.reason] ??= []).push(c.slug);
        continue;
      }
      if (!(await save({ ...c, listingDate: first.day, movedFrom: c.listingDate }, first.price))) continue;
      summary.moved.push(`${c.slug} ${c.listingDate} -> ${first.day}`);
    } catch (error) {
      const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
      summary.failed.push(`${c.slug}: ${error instanceof Error ? error.message : String(error)}${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : ''}`);
    }
  }
  return summary;
}
