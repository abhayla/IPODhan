/**
 * Requirement 1.5: when the own exchange's dates are the stored dates, a status that a website's dates
 * left behind follows them in the same wake. Only two steps back are taken: CLOSED to OPEN (bidding is
 * open again) and OPEN to UPCOMING (postponed). An admin status, a locked IPO and every other status stay.
 * The forward steps stay with the status updater.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { writeOpeningDayIpoFields } from '../services/data-persister.js';
import type { OpeningDayPayload, OpeningDaySource } from './opening-day-discovery.js';

export interface FollowRow {
  id: string;
  slug: string;
  segment: string | null;
  status: string;
  openDate: string | null;
  closeDate: string | null;
}

export interface StatusFollowerDeps {
  readRow: (ipoId: string) => Promise<FollowRow | null>;
  isLocked: (ipoId: string) => Promise<boolean>;
  /** The source of the stored status, or null. */
  statusSource: (ipoId: string) => Promise<string | null>;
  ipoRepository: Parameters<typeof writeOpeningDayIpoFields>[0]['ipoRepository'];
  fieldSources: Parameters<typeof writeOpeningDayIpoFields>[0]['fieldSources'];
  sourceTrackingEnabled: boolean;
}

/** Bidding ends at 17:00 IST: after that a CLOSED status on the close day is right. */
const BIDDING_ENDS_IST_HOUR = 17;

const istHour = (now: Date) =>
  Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(now));

export function statusAfterDateChange(row: FollowRow, now: Date, datesChanged: boolean): 'OPEN' | 'UPCOMING' | null {
  const today = istDayIso(now);
  const { status, openDate: open, closeDate: close } = row;
  if (!open || !close) return null;
  if (status === 'OPEN') return open > today ? 'UPCOMING' : null;
  if (status !== 'CLOSED' || open > today) return null;
  if (close > today) return 'OPEN';
  return close === today && datesChanged && istHour(now) < BIDDING_ENDS_IST_HOUR ? 'OPEN' : null;
}

export function createStatusFollower(c: StatusFollowerDeps) {
  return async (ipoId: string, source: OpeningDaySource, payload: OpeningDayPayload, datesChanged: boolean, now: Date): Promise<{ from: string; to: string } | null> => {
    const row = await c.readRow(ipoId);
    if (!row || row.openDate !== payload.openDate || row.closeDate !== payload.closeDate) return null;
    const to = statusAfterDateChange(row, now, datesChanged);
    if (!to || (await c.isLocked(ipoId)) || (await c.statusSource(ipoId)) === 'ADMIN') return null;
    const result = await writeOpeningDayIpoFields({
      ipoRepository: c.ipoRepository,
      fieldSources: c.fieldSources,
      sourceTrackingEnabled: c.sourceTrackingEnabled,
      source,
      existing: row,
      set: { status: to },
      slug: row.slug,
      segment: row.segment,
      sourceKeys: null,
      boundBy: `scraper:${source}`,
      confidence: source === 'NSE' ? 95 : 90,
      alreadyTracked: [],
    });
    return result.outcome === 'updated' ? { from: row.status, to } : null;
  };
}
