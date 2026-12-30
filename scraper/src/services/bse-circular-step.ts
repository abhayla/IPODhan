/**
 * Requirement 1.9: a postponement BSE announces only in a circular. Alert only for now (autoPostpone, coordinator
 * ruling 30 Dec 2026): the admin sets the status. Reads the exchange's public notice feed, and the
 * notice file only when its subject names an IPO that has not finished bidding. The feed holds one day's notices, so
 * this runs on every live wake, not only in the bidding window.
 */
import type { OpeningDayPayload, OpeningDaySource, OpeningDayWriteOutcome } from '../scheduler/opening-day-discovery.js';
import type { UnwrittenNotice } from './stated-pull-notice.js';
import type { sendOwnerAlert } from './owner-notify.js';
import { logger } from '../utils/logger.js';
import { isIssuePullSubject, isListedPostponement, isPullSubject, noticesAbout, parseNoticeFeed, readCircular, type BseNotice } from './bse-circular-decision.js';

export const BSE_NOTICE_FEED_URL = 'https://www.bseindia.com/data/xml/notices.xml';
const FETCH_TIMEOUT_MS = 10_000;
const MAX_NOTICE_BYTES = 5_000_000;
/** The live job wakes every 30 minutes; anything longer since the last good read is a missed read. */
const NORMAL_READ_GAP_MS = 45 * 60_000;

/** When the feed was last read in full, and the issue day (`YYYYMMDD`) of the newest notice it then held. */
export interface LastRead {
  at: number;
  day: string;
}

export interface CircularIpo {
  id: string;
  companyName: string;
  status: string;
  openDate: string | null;
  closeDate: string | null;
  symbol: string | null;
}

export interface CircularStepDeps {
  /** false = alert only: no status is written, and no notice naming the company is ever passed over in silence. */
  autoPostpone: boolean;
  loadTargets: (todayIso: string) => Promise<CircularIpo[]>;
  fetchFeed: () => Promise<string>;
  fetchNoticeText: (notice: BseNotice) => Promise<string>;
  writeStatus: (source: OpeningDaySource, payload: OpeningDayPayload, ipoId: string) => Promise<OpeningDayWriteOutcome>;
  alertUnwritten: (notice: UnwrittenNotice) => Promise<void>;
  env: string;
  loadLastRead: () => Promise<LastRead | null>;
  saveLastRead: (read: LastRead) => Promise<void>;
  isClaimed: (key: string) => Promise<boolean>;
  claim: (key: string) => Promise<void>;
  send: typeof sendOwnerAlert;
}

export interface CircularStepSummary {
  notices: number;
  written: string[];
  alerted: string[];
  success: boolean;
  errors: string[];
}

async function get(url: string): Promise<Response> {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res;
}

export const fetchNoticeFeed = async (): Promise<string> => (await get(BSE_NOTICE_FEED_URL)).text();

export async function noticePdfText(pdf: Buffer): Promise<string> {
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: pdf });
  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy();
  }
}

export async function fetchNoticeText(notice: BseNotice): Promise<string> {
  const bytes = Buffer.from(await (await get(notice.url)).arrayBuffer());
  if (bytes.length > MAX_NOTICE_BYTES) throw new Error(`notice ${notice.id} is ${bytes.length} bytes`);
  return noticePdfText(bytes);
}

async function alertUnread(ipo: CircularIpo, notice: BseNotice, reason: string, deps: CircularStepDeps, older?: BseNotice): Promise<boolean> {
  const says = older && isListedPostponement(older.title) ? 'announces the postponement' : 'may postpone or withdraw the issue';
  const earlier = older ? `\nAn earlier circular ${older.id} ${says}: "${older.title.slice(0, 300)}"\n${older.url}` : '';
  const key = `unread-bse-circular:${deps.env}:${ipo.id}:${notice.id}`;
  if (await deps.isClaimed(key)) return false;
  const out = await deps.send('P1', `[${deps.env}] BSE circular may change an issue: ${ipo.companyName}`, {
    body: `BSE circular ${notice.id}: "${notice.title.slice(0, 300)}"\n${notice.url}\nThe status on the page has not changed: ${reason}. Check the circular and set the status if it is right.${earlier}`,
    type: 'pull-notice-not-understood',
    dedupeKey: key,
  });
  if (!out.sent) {
    logger.warn({ companyName: ipo.companyName, notice: notice.id, reason: out.reason }, 'BSE circular alert not sent; retried on the next wake');
    return false;
  }
  await deps.claim(key);
  return true;
}

/** A postponement or withdrawal of a public issue whose subject matches no loaded IPO: the stored name may be wrong. */
async function alertUnmatched(notice: BseNotice, deps: CircularStepDeps): Promise<'none' | 'sent' | 'unsent'> {
  const key = `unmatched-bse-circular:${deps.env}:${notice.id}`;
  if (await deps.isClaimed(key)) return 'none';
  const out = await deps.send('P1', `[${deps.env}] BSE circular matches no IPO on the site`, {
    body: `BSE circular ${notice.id}: "${notice.title.slice(0, 300)}"\n${notice.url}\nIt reads as a postponement or withdrawal, and no open or upcoming IPO has this name. No status has changed. Check the circular against the IPO list.`,
    type: 'pull-notice-not-understood',
    dedupeKey: key,
  });
  if (!out.sent) return 'unsent';
  await deps.claim(key);
  return 'sent';
}

/**
 * BSE empties the feed when a new day's first notice goes in (seen 30 Dec 2026), so a feed with nothing from before
 * the last read is a real gap only when it is still the same day, or the last good read is older than one interval.
 */
async function alertGap(notices: readonly BseNotice[], deps: CircularStepDeps, now: number): Promise<'none' | 'sent' | 'unsent'> {
  const last = await deps.loadLastRead();
  if (last === null) return 'none';
  const times = notices.map((n) => n.publishedAt).filter(Number.isFinite);
  const oldest = times.length ? Math.min(...times) : null;
  if (oldest !== null && oldest <= last.at) return 'none';
  const newDay = notices.every((n) => n.id.slice(0, 8) > last.day);
  if (oldest !== null && newDay && now - last.at <= NORMAL_READ_GAP_MS) return 'none';
  const lastRead = last.at;
  const key = `bse-circular-gap:${deps.env}:${lastRead}`;
  if (await deps.isClaimed(key)) return 'none';
  const since = new Date(lastRead).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  const out = await deps.send('P1', `[${deps.env}] BSE circulars may have been missed`, {
    body: `The last good read of BSE's notice feed was ${since} IST. ${oldest === null ? 'The feed now gives no notice times' : 'Every notice it holds now is newer than that'}, so a postponement published in between may not have been seen. Check BSE's circulars for open and upcoming IPOs: ${BSE_NOTICE_FEED_URL}`,
    type: 'pull-notice-not-understood',
    dedupeKey: key,
  });
  if (!out.sent) return 'unsent';
  await deps.claim(key);
  return 'sent';
}

export async function runBseCircularCheck(deps: CircularStepDeps, todayIso: string, now: number = Date.now()): Promise<CircularStepSummary> {
  const summary: CircularStepSummary = { notices: 0, written: [], alerted: [], success: true, errors: [] };
  const targets = await deps.loadTargets(todayIso);
  if (targets.length === 0) {
    await deps.saveLastRead({ at: now, day: '' });
    return summary;
  }
  const notices = parseNoticeFeed(await deps.fetchFeed());
  summary.notices = notices.length;
  // An empty or reshaped feed must never read as "no postponements".
  if (notices.length === 0) throw new Error('BSE notice feed held no readable notice');
  const gap = await alertGap(notices, deps, now);
  if (gap === 'sent') summary.alerted.push('BSE notice feed');

  const matched = new Set<string>();
  for (const ipo of targets) {
    for (const n of noticesAbout(notices, ipo.companyName, true)) matched.add(n.id);
    // The newest notice decides: a later one, however worded, may correct or take back an earlier one.
    const [notice, ...rest] = noticesAbout(notices, ipo.companyName, !deps.autoPostpone);
    if (!notice) continue;
    try {
      const { openDate, closeDate } = ipo;
      const verdict = openDate && closeDate
        ? readCircular(notice.title, await deps.fetchNoticeText(notice), { companyName: ipo.companyName, openDate, closeDate })
        : ({ kind: 'unread', reason: 'the page has no open and close date to compare' } as const);
      if (verdict.kind === 'other-company' && deps.autoPostpone) continue;
      if (verdict.kind === 'status' && ipo.status === verdict.status) continue;
      if (verdict.kind !== 'status' || !deps.autoPostpone) {
        const reason = verdict.kind === 'unread' ? verdict.reason
          : verdict.kind === 'status' ? 'it reads as a postponement, and the automatic change is switched off'
          : 'the company name in the subject is not exactly this one';
        if (await alertUnread(ipo, notice, reason, deps, rest.find((n) => isPullSubject(n.title)))) summary.alerted.push(ipo.companyName);
        continue;
      }
      const outcome = await deps.writeStatus('BSE', {
        companyName: ipo.companyName,
        status: verdict.status,
        openDate: openDate as string,
        closeDate: closeDate as string,
        symbol: ipo.symbol,
        segment: undefined,
        listingExchange: 'BSE',
        offeringType: 'IPO',
        sourceKeys: [],
      }, ipo.id);
      logger.warn({ companyName: ipo.companyName, notice: notice.id, status: verdict.status, outcome }, 'BSE circular states the issue is pulled');
      if (outcome === 'updated') summary.written.push(ipo.companyName);
      else await deps.alertUnwritten({ ipoId: ipo.id, companyName: ipo.companyName, source: 'BSE', status: verdict.status, outcome });
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : '';
      summary.errors.push(`${ipo.companyName} circular ${notice.id}: ${error instanceof Error ? error.message : String(error)}${cause}`);
    }
  }
  let unsent = gap === 'unsent';
  for (const notice of notices.filter((n) => !matched.has(n.id) && isIssuePullSubject(n.title))) {
    const out = await alertUnmatched(notice, deps);
    if (out === 'sent') summary.alerted.push(`BSE notice ${notice.id}`);
    if (out === 'unsent') unsent = true;
  }
  summary.success = summary.errors.length === 0;
  // A failed notice or an unsent gap or unmatched alert keeps the old mark, so a later roll of the feed still alerts.
  if (summary.success && !unsent) {
    await deps.saveLastRead({ at: now, day: notices.map((n) => n.id.slice(0, 8)).sort().at(-1) as string });
  }
  logger.info({ notices: summary.notices, targets: targets.length, written: summary.written, alerted: summary.alerted }, 'BSE circulars read');
  return summary;
}
