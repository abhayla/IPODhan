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
 */
export const CURRENT_QUOTE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

type Instant = Date | string | null | undefined;

export interface StoredCurrentQuotes {
  currentPriceBse?: number | string | null;
  currentPriceNse?: number | string | null;
  currentPriceBseAsOf?: Instant;
  currentPriceNseAsOf?: Instant;
  currentGainPercent?: number | string | null;
  /** Ex-date of a bonus or split since listing. Required, so a reader that forgets to select it fails the build. */
  shareActionExDate: string | null | undefined;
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

function fresh(asOf: Instant, now: Date): Date | null {
  const at = toInstant(asOf);
  if (!at) return null;
  const age = now.getTime() - at.getTime();
  // An as-of ahead of now by more than the writer's own 5-minute guard is not a read.
  if (age > CURRENT_QUOTE_MAX_AGE_MS || age < -5 * 60_000) return null;
  return at;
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
    gainPercent: headline.price !== null && issue !== null ? Number((((headline.price - issue) / issue) * 100).toFixed(2)) : null,
  };
}

export function servedCurrentQuotes(row: StoredCurrentQuotes | null | undefined, now: Date): ServedCurrentQuotes {
  // Every reader shows the current price beside the issue price; on a new share basis that reads as a fall.
  if (shareActionInForce(row?.shareActionExDate, istDayIso(now))) return { ...NOTHING_SERVED };
  const bseAt = row ? fresh(row.currentPriceBseAsOf, now) : null;
  const nseAt = row ? fresh(row.currentPriceNseAsOf, now) : null;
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
  return row?.heldPrice ? withHeld(quotes, row.heldPrice) : quotes;
}

/**
 * A listing_performance row as an API may return it: every current-quote column carries what
 * `servedCurrentQuotes` serves, never the stored figure (OD-246, OD-282).
 */
export function withServedQuotes<T extends StoredCurrentQuotes>(row: T | null, now: Date) {
  if (!row) return null;
  const q = servedCurrentQuotes(row, now);
  const { heldPrice: _held, ...stored } = row;
  return {
    ...(stored as T),
    currentPrice: q.price,
    currentPriceBse: q.priceBse,
    currentPriceNse: q.priceNse,
    currentPriceBseAsOf: q.priceBseAsOf,
    currentPriceNseAsOf: q.priceNseAsOf,
    currentGainPercent: q.gainPercent,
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
