/**
 * A listing price no exchange daily file has confirmed two trading days after listing goes into the 09:00 admin
 * digest (requirement 1.11, row E-listing-price-never-confirmed), once per IPO per IST day while it stays so.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import logger from '../utils/logger.js';
import { redisDigestStore, type RecordedAdminEvent } from './admin-alerts.js';
import { defaultHolidayLookup } from './document-cycle-calendar-gate.js';
import { redisClaims } from './live-slot-miss-monitor.js';
import type { ListingDayCandidate } from '../scrapers/listing-day-price-step.js';

export const UNCONFIRMED_AFTER_TRADING_DAYS = 2;

export interface UnconfirmedDeps {
  today: string;
  isHoliday: (isoDay: string) => Promise<boolean>;
  isClaimed: (key: string) => Promise<boolean>;
  claim: (key: string) => Promise<void>;
  record: (event: RecordedAdminEvent) => Promise<void>;
  now?: Date;
}

async function tradingDaysAfter(from: string, to: string, isHoliday: UnconfirmedDeps['isHoliday']): Promise<number> {
  let days = 0;
  for (let t = Date.parse(`${from}T00:00:00Z`) + 86_400_000; t <= Date.parse(`${to}T00:00:00Z`) && days < UNCONFIRMED_AFTER_TRADING_DAYS; t += 86_400_000) {
    const weekday = new Date(t).getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !(await isHoliday(istDayIso(new Date(t))))) days++;
  }
  return days;
}

/** `waiting` = the rows still awaiting a daily file after this run. Returns the slugs added to the digest. */
export async function reportUnconfirmedPrices(waiting: ListingDayCandidate[], deps: UnconfirmedDeps): Promise<string[]> {
  const added: string[] = [];
  for (const c of waiting) {
    if (c.fileConfirmedBy) continue;
    if ((await tradingDaysAfter(c.listingDate, deps.today, deps.isHoliday)) < UNCONFIRMED_AFTER_TRADING_DAYS) continue;
    const key = `listing-price-unconfirmed:${c.id}:${deps.today}`;
    if (await deps.isClaimed(key)) continue;
    await deps.record({
      // app-clock-ok: the digest entry time is shown in the admin digest, never ordered against a database time
      at: (deps.now ?? new Date()).toISOString(), type: 'listing-price-unconfirmed', ipoId: c.id, slug: c.slug, status: 'LISTED',
      field: 'listing_performance.listingPrice', detail: `listed ${c.listingDate}, no exchange daily file has confirmed the price`, companyName: c.companyName,
    });
    await deps.claim(key);
    added.push(c.slug);
  }
  return added;
}

/** The live listing step's call, with the real claims, holiday list and digest store. Never fails the step. */
export async function reportUnconfirmedListingPrices(waiting: ListingDayCandidate[], redis: unknown, today: string): Promise<void> {
  try {
    const added = await reportUnconfirmedPrices(waiting, {
      today,
      isHoliday: (day) => defaultHolidayLookup.isHoliday(day),
      ...redisClaims(redis as never),
      record: redisDigestStore(redis as never, process.env.DEPLOY_SLOT ?? 'unknown-env').record,
    });
    if (added.length > 0) logger.warn({ added }, 'Listing prices not confirmed by a daily file: added to the admin digest');
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message : String(error) }, 'Unconfirmed listing price report failed (non-fatal)');
  }
}
