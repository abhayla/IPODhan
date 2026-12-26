/**
 * E-utazzo-dates-conflict. An IPO bids for at least three working days (SEBI ICDR reg. 266), yet BSE's
 * record 8177 states 24 to 24 December for an issue whose prospectus states 28 to 30. The exchanges rank
 * above every other source for dates, and a repeated exchange value releases the live-IPO hold, so the
 * record is judged here, as a whole, before any of it can be weighed: a one-day window never replaces a
 * stored window of more than one day. A correction notice arrives as a document and is not judged.
 * The BSE board walk and BSE opening-day job already take only a close-after-open pair
 * (`bse-bidding-window.ts`); this covers the record write doors and every NSE reading.
 */
import type { DataConflictsRepository, FieldSourcesRepository } from '@ipodhan/shared/repositories';
import { logger } from '../utils/logger.js';

export const ONE_DAY_WINDOW_REFUSED = 'ONE_DAY_EXCHANGE_WINDOW_REFUSED';

/** Offers for sale, rights and debt issues may run for a day; these may not. */
const MULTI_DAY_OFFERINGS: ReadonlySet<string> = new Set(['IPO', 'FPO']);
const WINDOW_STATUSES: ReadonlySet<string> = new Set(['UPCOMING', 'OPEN', 'CLOSED']);

export interface BiddingWindow {
  openDate?: unknown;
  closeDate?: unknown;
}

export interface StoredWindow extends BiddingWindow {
  id?: string;
  slug?: string | null;
  offeringType?: unknown;
}

const day = (v: unknown): string | null => {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
};

export function refusesOneDayWindow(source: string, incoming: BiddingWindow, stored: StoredWindow | null | undefined): boolean {
  if (source !== 'NSE' && source !== 'BSE') return false;
  if (!stored || (stored.offeringType != null && !MULTI_DAY_OFFERINGS.has(String(stored.offeringType)))) return false;
  const open = day(incoming.openDate);
  if (!open || open !== day(incoming.closeDate)) return false;
  const storedOpen = day(stored.openDate);
  const storedClose = day(stored.closeDate);
  return !!storedOpen && !!storedClose && storedClose > storedOpen;
}

/** The record without the refused window and the status that was read off it. */
export function withoutRefusedWindow<T extends object>(record: T): T {
  const out: Record<string, unknown> = { ...(record as Record<string, unknown>) };
  delete out.openDate;
  delete out.closeDate;
  if (WINDOW_STATUSES.has(String(out.status))) delete out.status;
  return out as T;
}

export interface RefusalRecorder {
  conflicts: Pick<DataConflictsRepository, 'upsertConflict'>;
  fieldSources: Pick<FieldSourcesRepository, 'findByField'>;
}

/**
 * The refusal is always logged with its counter, and written to `data_conflicts` when another source owns
 * the stored date (the table refuses a row where one source disagrees with itself). Never fails the write.
 */
export async function reportRefusedWindow(
  source: 'NSE' | 'BSE',
  incoming: BiddingWindow,
  stored: StoredWindow,
  recorder?: RefusalRecorder
): Promise<void> {
  logger.warn(
    { counter: 'one_day_window_refused', ipoId: stored.id, slug: stored.slug ?? null, source, incoming: day(incoming.openDate), storedOpen: day(stored.openDate), storedClose: day(stored.closeDate) },
    'one-day exchange window refused: stored dates and status kept'
  );
  if (!recorder || !stored.id) return;
  try {
    for (const fieldName of ['openDate', 'closeDate'] as const) {
      const owner = await recorder.fieldSources.findByField(stored.id, 'ipos', fieldName);
      if (!owner || owner.source === source) continue;
      await recorder.conflicts.upsertConflict({
        ipoId: stored.id,
        tableName: 'ipos',
        fieldName,
        source1: owner.source,
        value1: day(stored[fieldName]),
        source2: source,
        value2: day(incoming[fieldName]),
        resolvedSource: owner.source,
        resolutionReason: ONE_DAY_WINDOW_REFUSED,
        severity: 'CRITICAL',
      });
    }
  } catch (error) {
    logger.warn({ ipoId: stored.id, source, err: error instanceof Error ? error.message : String(error) }, 'one-day window refusal not recorded');
  }
}
