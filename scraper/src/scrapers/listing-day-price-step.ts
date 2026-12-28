/**
 * Listing day open and close from the exchanges' daily files (row E-listing-price-open). The live listing step reads
 * recent listings that have no exchange price yet; the repair tool runs the same loop with no window.
 *
 * The same loop corrects the listing date: when the stored day is not the security's first trading day in the files, the
 * first day after the close wins (row E-listing-date-hannah). Before a first day is traded, the stored date stands.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { decideListingDay, type DailyFileRead, type Exchange, type ListingDayDecision, type ListingDayIpo, type ListingDayNone } from '../services/listing-day-price.js';

/** Days a recent listing is retried by the live step; an older row is the repair's. */
export const LIVE_WINDOW_DAYS = 45;
/** A first trading day is looked for only this many days after the close (listing is T+3 working days). */
const FIRST_DAY_SEARCH_DAYS = 30;

export interface ListingDayCandidate extends ListingDayIpo {
  id: string;
  slug: string;
  companyName: string;
  offeringType: string;
  storedSource: string | null;
  storedListingPrice: number | null;
  storedOpen: string | null;
  /** An admin set or emptied the listing price: the daily files never write over it. */
  adminHeld?: boolean;
  storedClose?: string | null;
  closeDate?: string | null;
  /** An admin set, emptied or locked the listing date: the daily files never move it. */
  dateHeld?: boolean;
  /** The stored date this run is replacing with the first trading day. */
  movedFrom?: string;
}

export type ListingDayPrice = Extract<ListingDayDecision, { kind: 'price' }>;

export interface ListingDayStepDeps {
  fetchFile: (exchange: Exchange, isoDay: string) => Promise<DailyFileRead>;
  write: (candidate: ListingDayCandidate, price: ListingDayPrice) => Promise<void>;
  /** IST calendar day; no first trading day is looked for after it. */
  today?: string;
}

export interface ListingDaySummary {
  candidates: number;
  written: string[];
  /** "slug stored -> first trading day" for each listing date the files corrected. */
  moved: string[];
  /** Slugs that stay blank, per reason. */
  none: Partial<Record<ListingDayNone, string[]>>;
  failed: string[];
  /** File reads that failed (not merely absent), with their cause. */
  fileErrors: string[];
}

/**
 * `windowDays` null = every listed date (repair). An admin's price is never read over; an admin-held row is read
 * only for the day's high, low and close, while it has none.
 */
export function selectListingDayCandidates(rows: ListingDayCandidate[], today: string, windowDays: number | null): ListingDayCandidate[] {
  const from = windowDays === null ? '' : new Date(Date.parse(`${today}T00:00:00Z`) - windowDays * 86_400_000).toISOString().slice(0, 10);
  return rows.filter(
    (r) => r.offeringType === 'IPO' && !!r.listingDate && r.listingDate <= today && r.listingDate >= from &&
      (r.adminHeld ? !(Number(r.storedClose) > 0) : !(Number(r.storedOpen) > 0) && !(r.storedSource === 'MANUAL' && Number(r.storedListingPrice) > 0))
  );
}

const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Neither exchange published a file: a weekend or holiday (or a day not published yet). */
const noSession = (files: Record<Exchange, DailyFileRead>): boolean => files.NSE.state === 'absent' && files.BSE.state === 'absent';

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
    const decision = decideListingDay({ ...c, listingDate: day }, files);
    if (decision.kind === 'price') return { day, price: decision };
    if (decision.reason !== 'no-row') return null;
  }
  return null;
}

export async function runListingDayPrices(candidates: ListingDayCandidate[], deps: ListingDayStepDeps): Promise<ListingDaySummary> {
  const summary: ListingDaySummary = { candidates: candidates.length, written: [], moved: [], none: {}, failed: [], fileErrors: [] };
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
  for (const c of candidates) {
    try {
      const stored = { NSE: await read('NSE', c.listingDate), BSE: await read('BSE', c.listingDate) };
      const decision = decideListingDay(c, stored);
      if (decision.kind === 'price') {
        await deps.write(c, decision);
        summary.written.push(c.slug);
        continue;
      }
      const wrongDay = noSession(stored) || decision.reason === 'no-row' || decision.reason === 'not-first-day';
      const first = wrongDay ? await findFirstTradingDay(c, today, read) : null;
      if (!first) {
        (summary.none[decision.reason] ??= []).push(c.slug);
        continue;
      }
      await deps.write({ ...c, listingDate: first.day, movedFrom: c.listingDate }, first.price);
      summary.written.push(c.slug);
      summary.moved.push(`${c.slug} ${c.listingDate} -> ${first.day}`);
    } catch (error) {
      const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
      summary.failed.push(`${c.slug}: ${error instanceof Error ? error.message : String(error)}${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : ''}`);
    }
  }
  return summary;
}
