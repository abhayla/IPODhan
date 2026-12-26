/**
 * OD-234: lists, search, calendars and filters must not call an IPO "Listed" when the detail page says
 * "Listing not confirmed". One read gives the affected ids (the same shared predicate as the detail page);
 * lists mark their rows, and Listed filters
 * in the repository leave the ids out of rows and counts.
 */
import { sql } from 'drizzle-orm';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { computeListingNotConfirmed } from './listing-not-confirmed';
import { listingForReader } from '@/lib/ipo-detail/listing-for-reader';
import { logger } from '@/lib/logger';

interface Executor {
  execute(query: ReturnType<typeof sql>): Promise<unknown>;
}

interface WitnessRow {
  id: string;
  status: string;
  open_date: string | null;
  close_date: string | null;
  listing_date: string | null;
  listing_price_historical: string | null;
  listing_price: string | null;
  source: string | null;
  witnesses: unknown;
}

/** Only rows holding a NOT_LISTED answer are read, so this stays a handful of rows. */
const candidates = sql`
  SELECT i.id::text AS id, i.status::text AS status,
         to_char(i.open_date, 'YYYY-MM-DD') AS open_date, to_char(i.close_date, 'YYYY-MM-DD') AS close_date,
         to_char(i.listing_date, 'YYYY-MM-DD') AS listing_date,
         i.listing_price_historical, lp.listing_price, fs.source::text AS source, fs.witnesses
    FROM field_sources fs
    JOIN ipos i ON i.id = fs.ipo_id
    LEFT JOIN listing_performance lp ON lp.ipo_id = i.id
   WHERE fs.table_name = 'ipos' AND fs.field_name = 'listingDate' AND fs.row_key = ''
     AND i.hidden_at IS NULL AND i.status = 'LISTED' AND fs.witnesses @> '[{"outcome":"NOT_LISTED"}]'::jsonb`;

/** A failed read returns no ids (fail open, as the detail page does) and says why. */
export async function loadListingNotConfirmedIds(db: Executor, now: Date = new Date()): Promise<Set<string>> {
  try {
    const res = (await db.execute(candidates)) as { rows?: WitnessRow[] } | WitnessRow[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    const today = istDayIso(now);
    return new Set(
      rows
        .filter((r) =>
          computeListingNotConfirmed({
            ipo: {
              status: r.status,
              openDate: r.open_date,
              closeDate: r.close_date,
              listingDate: r.listing_date,
              listingPriceHistorical: r.listing_price_historical,
            },
            listingPerformancePrice: r.listing_price,
            dateRow: { source: r.source, witnesses: r.witnesses },
            today,
          })
        )
        .map((r) => r.id)
    );
  } catch (e) {
    const cause = (e as { cause?: { message?: string; code?: string } } | null)?.cause;
    logger.warn(
      { err: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code },
      '[listing-not-confirmed] list read failed'
    );
    return new Set();
  }
}

/**
 * The one shaping of list rows for a reader. A listing date is taken off a row that is not confirmed as listed
 * (OD-234), withdrawn, or closed with its date past and no exchange record (OD-388); `listingState` / `listingNotConfirmed`
 * tell the list what to print instead.
 */
export function markListingNotConfirmed<T extends { id: string; status?: string | null; listingDate?: string | Date | null }>(
  rows: T[],
  ids: ReadonlySet<string>,
  today: string = istDayIso()
): T[] {
  return rows.map((r) => {
    if (ids.has(r.id)) return { ...r, listingDate: null, listingNotConfirmed: true };
    const day = r.listingDate instanceof Date ? r.listingDate.toISOString() : (r.listingDate ?? null);
    const { state } = listingForReader({ status: r.status ?? null, listingDate: day }, today);
    return state === 'dated' ? r : { ...r, listingDate: null, listingState: state };
  });
}
