import { istDayIso } from './ist-day';
import { shareActionInForce } from './share-action';

/**
 * OD-246: what a reader may serve as a "current" price from listing_performance.
 *
 * The post-listing price job writes each exchange's quote with the exchange's own as-of
 * instant. A quote with no as-of (written before the job owned the columns) or older than
 * CURRENT_QUOTE_MAX_AGE_MS is not served: blank is honest, an old price labelled current is not.
 *
 * The age limit is 7 days. The job runs only in market hours, so the longest normal gap is a
 * Friday close read until the Monday open (about 65 h), and a long holiday cluster (a
 * Wednesday close read until a Tuesday open) is 6 days. Past 7 days the job has stopped
 * writing the row (stopped job, or the IPO left its 90-day window): the price is no longer current.
 *
 * Requirement 10.7: inside the window a served price is delayed by CURRENT_QUOTE_DELAY_MINUTES and
 * carries the exchange's time. After the window the last price stays with its date, marked
 * `isLast`, with no current gain. A price the job stopped writing before the window's last
 * 7 days is not a last price and stays blank.
 */
export const CURRENT_QUOTE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const CURRENT_QUOTE_DELAY_MINUTES = 15;
/** OD-29: the price job's window on `listing_date` (listing day is day 1). A scraper test holds the two equal. */
export const CURRENT_QUOTE_WINDOW_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** True from day 91 after listing (IST dates), when the price job no longer reads this IPO. */
export function currentQuoteWindowClosed(listingDate: string | null | undefined, now: Date): boolean {
  if (!listingDate) return false;
  return listingDate.slice(0, 10) <= istDayIso(new Date(now.getTime() - CURRENT_QUOTE_WINDOW_DAYS * DAY_MS));
}

/** The earliest IST day a quote may carry and still be the closed window's last price. */
function lastPriceFloorDay(listingDate: string): string {
  const days = CURRENT_QUOTE_WINDOW_DAYS - 1 - CURRENT_QUOTE_MAX_AGE_MS / DAY_MS;
  return new Date(Date.parse(`${listingDate.slice(0, 10)}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

type Instant = Date | string | null | undefined;

export interface StoredCurrentQuotes {
  currentPriceBse?: number | string | null;
  currentPriceNse?: number | string | null;
  currentPriceBseAsOf?: Instant;
  currentPriceNseAsOf?: Instant;
  currentGainPercent?: number | string | null;
  /** Ex-date of a bonus or split since listing. Required, so a reader that forgets to select it fails the build. */
  shareActionExDate: string | null | undefined;
  /** `ipos.listing_date`. Required for the same reason. */
  listingDate: string | null | undefined;
  /** Set by `attachHeldCurrentPrices` when an admin holds the current price (requirement 1.29). */
  heldPrice?: HeldCurrentPrice | null;
}

export interface HeldQuote {
  price: number | string | null;
  /** Null when the admin gave no time. */
  asOf: Instant;
}

/** The held headline price; `nse` / `bse` are set on the exchange columns the hold replaces. */
export interface HeldCurrentPrice extends HeldQuote {
  issuePrice: number | string | null;
  nse?: HeldQuote;
  bse?: HeldQuote;
}

export interface ServedCurrentQuotes {
  priceBse: number | null;
  priceNse: number | null;
  /** Each served quote's own exchange as-of, ISO. */
  priceBseAsOf: string | null;
  priceNseAsOf: string | null;
  /** The quote with the newer as-of, NSE on a tie (the price job writes this same pick). */
  price: number | null;
  /** The headline price's exchange as-of, ISO; null when no quote is served. */
  asOf: string | null;
  gainPercent: number | null;
  /** Present only when the served price is the closed window's last price, not a current one. */
  isLast?: true;
  /** Present only on a price an admin holds: it is not an exchange quote, so it is never called delayed. */
  isHeld?: true;
  priceNseIsHeld?: true;
  priceBseIsHeld?: true;
}

/** A naive `timestamp` column comes back as a Date, or as UTC text from a raw query. */
function toInstant(value: Instant): Date | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const text = String(value).trim();
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(text) ? text.replace(' ', 'T') : `${text.replace(' ', 'T')}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function num(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** `lastPriceFloor` is set once the window is closed: age no longer counts, the day of the read does. */
function servable(asOf: Instant, now: Date, lastPriceFloor: string | null): Date | null {
  const at = toInstant(asOf);
  if (!at) return null;
  const age = now.getTime() - at.getTime();
  // An as-of ahead of now by more than the writer's own 5-minute guard is not a read.
  if (age < -5 * 60_000) return null;
  const tooOld = lastPriceFloor ? istDayIso(at) < lastPriceFloor : age > CURRENT_QUOTE_MAX_AGE_MS;
  return tooOld ? null : at;
}

const NOTHING_SERVED: ServedCurrentQuotes = {
  priceBse: null, priceNse: null, priceBseAsOf: null, priceNseAsOf: null, price: null, asOf: null, gainPercent: null,
};

/** An admin's price is not a quote: it has no age limit and may have no time. */
function servedHeldQuote(held: HeldQuote): { price: number | null; asOf: string | null } {
  const price = num(held.price);
  return { price, asOf: price === null ? null : (toInstant(held.asOf)?.toISOString() ?? null) };
}

/** A column the hold does not replace keeps what the exchange quote serves. */
function withHeld(quotes: ServedCurrentQuotes, held: HeldCurrentPrice): ServedCurrentQuotes {
  const headline = servedHeldQuote(held);
  const nse = held.nse ? servedHeldQuote(held.nse) : { price: quotes.priceNse, asOf: quotes.priceNseAsOf };
  const bse = held.bse ? servedHeldQuote(held.bse) : { price: quotes.priceBse, asOf: quotes.priceBseAsOf };
  const issue = num(held.issuePrice);
  return {
    priceNse: nse.price,
    priceNseAsOf: nse.asOf,
    priceBse: bse.price,
    priceBseAsOf: bse.asOf,
    ...headline,
    ...(headline.price === null ? {} : { isHeld: true as const }),
    ...(held.nse && nse.price !== null ? { priceNseIsHeld: true as const } : {}),
    ...(held.bse && bse.price !== null ? { priceBseIsHeld: true as const } : {}),
    gainPercent: headline.price !== null && issue !== null ? Number((((headline.price - issue) / issue) * 100).toFixed(2)) : null,
  };
}

export function servedCurrentQuotes(row: StoredCurrentQuotes | null | undefined, now: Date): ServedCurrentQuotes {
  // Every reader shows the current price beside the issue price; on a new share basis that reads as a fall.
  if (shareActionInForce(row?.shareActionExDate, istDayIso(now))) return { ...NOTHING_SERVED };
  const closed = currentQuoteWindowClosed(row?.listingDate, now);
  const floor = closed && row?.listingDate ? lastPriceFloorDay(row.listingDate) : null;
  const bseAt = row ? servable(row.currentPriceBseAsOf, now, floor) : null;
  const nseAt = row ? servable(row.currentPriceNseAsOf, now, floor) : null;
  const priceBse = bseAt ? num(row?.currentPriceBse) : null;
  const priceNse = nseAt ? num(row?.currentPriceNse) : null;
  // The headline is the quote with the newer exchange as-of; a tie goes to NSE (a BSE-only listing has no NSE quote, so the tie never arises there).
  let useNse = priceNse !== null;
  if (priceNse !== null && priceBse !== null && nseAt && bseAt) {
    const diff = nseAt.getTime() - bseAt.getTime();
    useNse = diff >= 0;
  }
  const headlineAt = useNse ? nseAt : priceBse !== null ? bseAt : null;
  const price = useNse ? priceNse : priceBse;
  const gain = price === null ? null : row?.currentGainPercent;
  const quotes: ServedCurrentQuotes = {
    priceBse,
    priceNse,
    priceBseAsOf: priceBse !== null && bseAt ? bseAt.toISOString() : null,
    priceNseAsOf: priceNse !== null && nseAt ? nseAt.toISOString() : null,
    price,
    asOf: headlineAt ? headlineAt.toISOString() : null,
    gainPercent: gain === null || gain === undefined || gain === '' ? null : Number.isFinite(Number(gain)) ? Number(gain) : null,
  };
  const served = row?.heldPrice ? withHeld(quotes, row.heldPrice) : quotes;
  // A gain on a last price would read as today's, so none is served after the window.
  if (!closed) return served;
  return served.price === null ? { ...served, gainPercent: null } : { ...served, gainPercent: null, isLast: true };
}

/**
 * A listing_performance row as an API may return it: every current-quote column carries what
 * `servedCurrentQuotes` serves, never the stored figure (OD-246, OD-282).
 */
export function withServedQuotes<T extends StoredCurrentQuotes>(row: T | null, now: Date, listingDate?: string | null) {
  if (!row) return null;
  // `ipos.listing_date` decides the window; the row keeps and returns its own.
  const q = servedCurrentQuotes({ ...row, listingDate: listingDate ?? row.listingDate }, now);
  const { heldPrice: _held, ...stored } = row;
  return {
    ...(stored as T),
    currentPrice: q.price,
    currentPriceBse: q.priceBse,
    currentPriceNse: q.priceNse,
    currentPriceBseAsOf: q.priceBseAsOf,
    currentPriceNseAsOf: q.priceNseAsOf,
    currentGainPercent: q.gainPercent,
    currentPriceDelayMinutes: q.price === null || q.isLast || q.isHeld ? null : CURRENT_QUOTE_DELAY_MINUTES,
    currentPriceIsLast: q.isLast === true,
    currentPriceIsHeld: q.isHeld === true,
    currentPriceNseIsHeld: q.priceNseIsHeld === true,
    currentPriceBseIsHeld: q.priceBseIsHeld === true,
  };
}

/**
 * OD-246: the columns only the post-listing price job writes. A report-25 value, a manual script
 * or any other caller going through `upsert` must not set them: a stored price would then be served
 * under the job's fresh exchange time.
 */
export const JOB_OWNED_QUOTE_COLUMNS = [
  'currentPrice',
  'currentPriceBse',
  'currentPriceNse',
  'currentPriceBseAsOf',
  'currentPriceNseAsOf',
  'currentGainPercent',
] as const;

export function withoutJobOwnedQuotes<T extends Record<string, unknown>>(data: T): T {
  const kept: Record<string, unknown> = { ...data };
  for (const k of JOB_OWNED_QUOTE_COLUMNS) delete kept[k];
  return kept as T;
}
