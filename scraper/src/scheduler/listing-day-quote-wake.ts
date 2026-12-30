/**
 * `--job=listing` (requirement 1.11): every 15 minutes from 10:15 IST, for the IPOs that list today. First the daily
 * files (they end the retries), then the intraday quote for whatever is still blank. Its own lock: it writes only the
 * listing figures, into blanks, so it never waits behind the price or live job.
 */
import { db, getRedisClient } from '@ipodhan/shared';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import logger from '../utils/logger.js';
import { DistributedLock } from '../utils/distributed-lock.js';
import { fetchDailyFile } from '../scrapers/exchange-daily-file.js';
import { fetchNseSymbolQuoteRaw } from '../scrapers/nse-api-client.js';
import { fetchBseScripMaster } from '../scrapers/bse-scrip-master.js';
import { runListingDayPrices, selectListingDayCandidates } from '../scrapers/listing-day-price-step.js';
import { istMinutes, oncePerFile, OPEN_READ_IST_MINUTES, readBseDayFigures, readNseDayFigures, runListingDayQuotes, selectQuoteCandidates } from '../scrapers/listing-day-quote.js';
import { createPacer, defaultBseRawFetch, EXCHANGE_CALL_GAP_MS, EXCHANGE_REQUEST_TIMEOUT_MS } from '../scrapers/post-listing-quote.js';
import { listingDayQuoteWriter, listingDayWriter, loadListingDayRows } from '../services/listing-day-price-store.js';

export const LISTING_LOCK_RESOURCE = 'scraper:listing-day';
export const LISTING_LOCK_TTL_MS = 4 * 60 * 1000;

export interface ListingDayWakeResult {
  exitCode: number;
  /** IPOs whose figures were written: their status and pages can now be refreshed. */
  written: string[];
}

export async function runListingDayQuoteWake(now: Date = new Date()): Promise<ListingDayWakeResult> {
  const idle = { exitCode: 0, written: [] };
  if (istMinutes(now) < OPEN_READ_IST_MINUTES) return idle;
  const today = istDayIso(now);
  const listingToday = async () => (await loadListingDayRows()).filter((r) => r.listingDate === today);
  const redis = getRedisClient();
  const lock = new DistributedLock(redis);
  let token: string | null = null;
  try {
    if ((await listingToday()).length === 0) return idle;
    const lockResult = await lock.acquire(LISTING_LOCK_RESOURCE, { ttl: LISTING_LOCK_TTL_MS });
    if (!lockResult.acquired) {
      logger.warn({ lockResource: LISTING_LOCK_RESOURCE }, 'Listing day job: the previous run still holds the lock - skipping, exit 0');
      return idle;
    }
    token = lockResult.token;
    const fetchFile = oncePerFile(fetchDailyFile);
    const files = await runListingDayPrices(selectListingDayCandidates(await listingToday(), today, 0), {
      fetchFile,
      write: listingDayWriter(redis),
    });
    const pace = createPacer(EXCHANGE_CALL_GAP_MS);
    let scrips: Map<string, string> | null = null;
    const summary = await runListingDayQuotes(selectQuoteCandidates(await listingToday(), now), {
      now,
      readNse: (symbol, segment) =>
        readNseDayFigures(symbol, segment, async (s, series) => {
          await pace();
          return fetchNseSymbolQuoteRaw(s, series, EXCHANGE_REQUEST_TIMEOUT_MS);
        }),
      readBse: (scripCode) =>
        readBseDayFigures(scripCode, async (url) => {
          await pace();
          return defaultBseRawFetch(url);
        }),
      bseScripCode: async (isin) => {
        if (!scrips) {
          await pace();
          const master = await fetchBseScripMaster({ timeoutMs: 2 * EXCHANGE_REQUEST_TIMEOUT_MS });
          scrips = new Map([...master.byIsin].map(([key, row]) => [key, row.scripCode]));
        }
        return scrips.get(isin) ?? null;
      },
      fetchFile,
      write: listingDayQuoteWriter(redis),
    });
    logger.info({ file: files, quote: summary }, 'Listing day job: run complete');
    const failed = [...files.failed, ...summary.failed];
    if (failed.length > 0) logger.error({ failed }, 'Listing day job: writes failed');
    return { exitCode: failed.length > 0 ? 1 : 0, written: [...files.written, ...summary.written] };
  } catch (error) {
    const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
    logger.error({ error: error instanceof Error ? error.message : String(error), cause: cause?.message, code: cause?.code }, 'Listing day job failed');
    return { exitCode: 1, written: [] };
  } finally {
    if (token) await lock.release(LISTING_LOCK_RESOURCE, token).catch(() => false);
  }
}
