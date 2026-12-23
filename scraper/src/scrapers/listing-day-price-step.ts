/**
 * Listing day open and close from the exchanges' daily files (row E-listing-price-open). The live listing step reads
 * recent listings that have no exchange price yet; the repair tool runs the same loop with no window.
 */
import { decideListingDay, type DailyFileRead, type Exchange, type ListingDayDecision, type ListingDayIpo, type ListingDayNone } from '../services/listing-day-price.js';

/** Days a recent listing is retried by the live step; an older row is the repair's. */
export const LIVE_WINDOW_DAYS = 45;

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
}

export type ListingDayPrice = Extract<ListingDayDecision, { kind: 'price' }>;

export interface ListingDayStepDeps {
  fetchFile: (exchange: Exchange, isoDay: string) => Promise<DailyFileRead>;
  write: (candidate: ListingDayCandidate, price: ListingDayPrice) => Promise<void>;
}

export interface ListingDaySummary {
  candidates: number;
  written: string[];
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

export async function runListingDayPrices(candidates: ListingDayCandidate[], deps: ListingDayStepDeps): Promise<ListingDaySummary> {
  const summary: ListingDaySummary = { candidates: candidates.length, written: [], none: {}, failed: [], fileErrors: [] };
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
      const decision = decideListingDay(c, { NSE: await read('NSE', c.listingDate), BSE: await read('BSE', c.listingDate) });
      if (decision.kind === 'none') {
        (summary.none[decision.reason] ??= []).push(c.slug);
        continue;
      }
      await deps.write(c, decision);
      summary.written.push(c.slug);
    } catch (error) {
      const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
      summary.failed.push(`${c.slug}: ${error instanceof Error ? error.message : String(error)}${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : ''}`);
    }
  }
  return summary;
}
