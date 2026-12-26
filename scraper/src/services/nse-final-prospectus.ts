/**
 * OD-370: NSE publishes a mainboard final prospectus as `corporate/FP_<ISIN>_<filing date>.pdf`,
 * usually a day or two after close. No payload this service reads carries that link and SEBI lists the
 * same filing days or weeks later, so a listed IPO stayed without its final price and post-issue
 * holding. The ISIN binds the file to the issue; only the date in the name has to be found.
 */

import { sql } from 'drizzle-orm';
import { db } from '@ipodhan/shared';
import { nextDataJobSlotBoundary } from '@ipodhan/shared/scheduler/data-job-slots';
import { THIRD_PARTY_URL_PATTERN } from '@ipodhan/shared/utils/third-party-hosts';
import { markTypeFoundFromZip } from './zip-member-documents.js';
import type { DocumentDiscoveryRunner, DiscoveryIpo, RunnerDeps } from './document-discovery-runner.js';

const NSE_FINAL_BASE = 'https://nsearchives.nseindia.com/corporate';
/** The prospectus is filed with the RoC before listing; a week after close covers holidays. */
const FILING_DAYS_AFTER_CLOSE = 7;
/** OD-370: current IPOs only; older ones stay postponed (D113). */
const LISTED_DAYS = 30;
/** Each hit is a 10 to 50 MB download inside a shared wake. */
export const NSE_FINAL_IPOS_PER_WAKE = 5;

const SLOT_MEMO_TTL_SECONDS = 24 * 60 * 60;
/** After no answer: long enough for other IPOs to be reached first, short enough to retry today. */
const FAILURE_MEMO_TTL_SECONDS = 60 * 60;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Dates are `YYYY-MM-DD`, as the database holds them. */
export interface NseFinalIpo {
  id: string;
  companyName: string;
  symbol: string | null;
  segment: string | null;
  status: string;
  isin: string;
  cin: string | null;
  openDate: string | null;
  closeDate: string;
  listingDate: string | null;
}

/** Every address the file can be at: the days after close, never past today in India. */
export function nseFinalProspectusUrls(isin: string, closeDate: string, now: Date): { date: string; url: string }[] {
  if (!/^IN[A-Z0-9]{10}$/.test(isin)) return [];
  const today = new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
  const close = Date.parse(`${closeDate}T00:00:00Z`);
  const urls: { date: string; url: string }[] = [];
  for (let day = 1; day <= FILING_DAYS_AFTER_CLOSE; day++) {
    const at = new Date(close + day * DAY_MS);
    if (Number.isNaN(at.getTime())) return [];
    const date = at.toISOString().slice(0, 10);
    if (date > today) break;
    const [year, month, dd] = date.split('-');
    urls.push({ date, url: `${NSE_FINAL_BASE}/FP_${isin}_${dd}${MONTHS[Number(month) - 1]}${year}.pdf` });
  }
  return urls;
}

/** Mainboard IPOs closed and not yet long listed that hold no official prospectus. */
export const NSE_FINAL_MISSING_SQL = `
    SELECT i.id, i.company_name AS "companyName", i.symbol, i.segment::text AS segment,
           i.status::text AS status, i.isin, i.cin,
           to_char(i.open_date, 'YYYY-MM-DD') AS "openDate",
           to_char(i.close_date, 'YYYY-MM-DD') AS "closeDate",
           to_char(i.listing_date, 'YYYY-MM-DD') AS "listingDate"
      FROM ipos i
     WHERE i.segment::text = 'MAINBOARD'
       AND i.offering_type = 'IPO'
       AND i.hidden_at IS NULL
       AND i.isin IS NOT NULL
       AND i.close_date < CURRENT_DATE
       AND (i.status::text = 'CLOSED'
         OR (i.status::text = 'LISTED' AND i.listing_date >= CURRENT_DATE - ${LISTED_DAYS}))
       AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.ipo_id = i.id AND d.type::text = 'PROSPECTUS'
             AND d.is_active IS NOT FALSE AND d.url !~* '${THIRD_PARTY_URL_PATTERN}')
     ORDER BY i.close_date DESC, i.id
`;

export async function loadIposMissingFinal(): Promise<NseFinalIpo[]> {
  const result = await db.execute(sql.raw(NSE_FINAL_MISSING_SQL));
  return (result as unknown as { rows: NseFinalIpo[] }).rows;
}

export interface NseFinalDeps {
  loadMissing: () => Promise<NseFinalIpo[]>;
  /** The same verified download every other found link goes through. */
  runner: Pick<DocumentDiscoveryRunner, 'fetchLinkedDocument'>;
  store: RunnerDeps['store'];
  redis: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  };
  logger: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void };
  /** False once the wake should start no further download. */
  hasTime: () => boolean;
  now?: Date;
}

export interface NseFinalSummary {
  missing: number;
  asked: number;
  stored: number;
}

/**
 * Each IPO is asked once per data slot; a day with no file answers 404 and costs one request. Anything
 * else is NSE not answering: the pass stops and that IPO is asked again within the hour.
 */
export async function runNseFinalProspectusPass(deps: NseFinalDeps): Promise<NseFinalSummary> {
  const now = deps.now ?? new Date();
  const slot = nextDataJobSlotBoundary(now).toISOString();
  const missing = await deps.loadMissing();
  const summary: NseFinalSummary = { missing: missing.length, asked: 0, stored: 0 };

  const remember = async (memo: string, seconds: number, ipoId: string) => {
    try {
      await deps.redis.set(memo, '1', 'EX', seconds);
    } catch (err) {
      deps.logger.warn({ err, ipoId }, 'OD-370: slot memo not set');
    }
  };

  for (const ipo of missing) {
    if (summary.asked >= NSE_FINAL_IPOS_PER_WAKE || !deps.hasTime()) break;
    const urls = nseFinalProspectusUrls(ipo.isin, ipo.closeDate, now);
    if (urls.length === 0) continue;
    const memo = `scraper:nse-final-prospectus:${slot}:${ipo.id}`;
    try {
      if ((await deps.redis.get(memo)) !== null) continue;
    } catch (err) {
      deps.logger.warn({ err, ipoId: ipo.id }, 'OD-370: slot memo not read; asking anyway');
    }
    summary.asked++;

    const subject: DiscoveryIpo = {
      id: ipo.id,
      companyName: ipo.companyName,
      symbol: ipo.symbol,
      segment: ipo.segment as DiscoveryIpo['segment'],
      stage: ipo.status === 'LISTED' ? 'LISTED' : 'CLOSED',
      cin: ipo.cin,
      openDate: ipo.openDate,
      closeDate: ipo.closeDate,
      listingDate: ipo.listingDate,
    };
    try {
      let outOfTime = false;
      let unanswered = false;
      for (const { date, url } of urls) {
        if (!deps.hasTime()) {
          outOfTime = true;
          break;
        }
        const { attempts, stored } = await deps.runner.fetchLinkedDocument(subject, {
          url,
          type: 'PROSPECTUS',
          source: 'NSE',
          title: `${ipo.companyName} - Prospectus`,
          filingDate: new Date(`${date}T00:00:00Z`),
        });
        const failed = attempts.find((a) => a.http !== 200 && a.http !== 404);
        if (failed) {
          unanswered = true;
          deps.logger.warn({ ipoId: ipo.id, url, http: failed.http }, 'OD-370: NSE did not answer; pass stopped');
          break;
        }
        if (!attempts.some((a) => a.http === 200)) continue;
        if (stored?.storedType === 'PROSPECTUS') {
          summary.stored++;
          await markTypeFoundFromZip(deps.store, ipo.id, 'PROSPECTUS', stored.documentId, url, now, 'found_at_nse_by_isin');
        } else {
          deps.logger.warn({ ipoId: ipo.id, url, attempts }, 'OD-370: NSE served the file, not stored');
        }
        break;
      }
      if (unanswered) {
        await remember(memo, FAILURE_MEMO_TTL_SECONDS, ipo.id);
        break;
      }
      if (!outOfTime) await remember(memo, SLOT_MEMO_TTL_SECONDS, ipo.id);
    } catch (err) {
      deps.logger.warn({ err, ipoId: ipo.id }, 'OD-370: NSE final prospectus not fetched (non-fatal)');
    }
  }

  if (summary.asked > 0) deps.logger.info(summary, 'OD-370: NSE final prospectus pass');
  return summary;
}
