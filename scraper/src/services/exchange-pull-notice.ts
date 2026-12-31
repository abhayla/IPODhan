/**
 * W1-09 (requirement 1.9): show a postponed or withdrawn open issue within one live wake. It is the `onTarget` hook of
 * the live dates step. Only a status the exchange states is written: BSE's own notes on the IPO's record, or NSE's
 * status text / name suffix on its current list. No statement, no write: an IPO missing from both lists is already one
 * report line of the dates step (`onNoList`).
 *
 * The BSE record is read by IPO number, not picked from the board: a pulled issue can leave the board.
 */
import {
  bseSourceKeys,
  classifyRecordNotes,
  parseIssuePeriod,
  readBsePriceBand,
  type BSEDetailRow,
} from '../scrapers/bse-api-scraper.js';
import type { LiveExchangeReading, LiveIpoTarget } from '../scheduler/live-dates-status.js';
import type { OpeningDayPayload, OpeningDaySource, OpeningDayWriteOutcome } from '../scheduler/opening-day-discovery.js';
import type { UnwrittenNotice } from './stated-pull-notice.js';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { logger } from '../utils/logger.js';
import { reportUnreadNotice, type UnreadNoticeDeps, type UnreadNoticeInput } from './unread-pull-notice.js';

export type PulledStatus = 'WITHDRAWN' | 'POSTPONED';

export interface PullNoticeDeps {
  /** `ipos.bse_ipo_no` (the ACTIVE BSE_IPO_NO key, OD-85) and symbol of one stored row. */
  storedKeys: (ipoId: string) => Promise<{ bseIpoNo: number | null; symbol: string | null }>;
  readBseDetail: (ipoNo: number) => Promise<BSEDetailRow | null>;
  /** SET status on exactly this stored row, through the OD-87 writer (admin hold, IPO lock, consolidation). */
  writeStatus: (source: OpeningDaySource, payload: OpeningDayPayload, ipoId: string) => Promise<OpeningDayWriteOutcome>;
  /** A stated notice that no write stored: tell the admin (once), never only a log line. */
  alertUnwritten?: (notice: UnwrittenNotice) => Promise<void>;
  /** Keeps a refused BSE band as BSE's answer for this IPO. Never throws. */
  recordRefusedBand?: (ipoId: string, band: { printed: unknown; reason: string }) => Promise<void>;
  readTimeoutMs?: number;
  /** Tests only; production uses Redis claims and the Notifier. */
  unreadNotice?: UnreadNoticeDeps;
}

export interface PullNoticeResult {
  source: OpeningDaySource;
  status: PulledStatus;
  outcome: OpeningDayWriteOutcome;
}

/** NSE puts the notice at the end of the company name ("… Limited-Issue postponed", F-127). */
const NSE_NAME_NOTICE = /\s*[-–—]\s*issue\s+(postponed|withdrawn)\s*$/i;

function nseNotice(row: OpeningDayPayload): PulledStatus | null {
  if (row.status === 'WITHDRAWN' || row.status === 'POSTPONED') return row.status;
  const suffix = NSE_NAME_NOTICE.exec(row.companyName)?.[1];
  return suffix ? (suffix.toUpperCase() as PulledStatus) : null;
}

// BSE keeps serving a pulled record after the issue is relaunched under a new number (F-128): a record whose
// window ended before the stored issue opens speaks of that earlier attempt, not of this one.
function isEarlierAttempt(detail: BSEDetailRow, openDate: string): boolean {
  const recordClose = parseIssuePeriod(detail.Issue_Period ?? '').close;
  return !!recordClose && recordClose < openDate;
}

function bseStatement(
  c: { companyName: string; openDate: string; closeDate: string; symbol: string | null },
  detail: BSEDetailRow,
): { status: PulledStatus; payload: OpeningDayPayload; refused?: { printed: unknown; reason: string } } | null {
  const names = [c.companyName, detail.ScripName];
  const status = classifyRecordNotes([detail.Notes, detail.Remarks, detail.Public_Notices], names);
  if (!status) return null;
  if (isEarlierAttempt(detail, c.openDate)) return null;
  const shares = parseInt(String(detail.Issue_Size_No_of_shares || '0').replace(/[,\s]/g, ''), 10);
  const band = readBsePriceBand(detail, 'pull-notice', c.companyName);
  return {
    status,
    ...(band.refused ? { refused: { printed: detail.Price_Band, reason: band.refused } } : {}),
    payload: {
      // Stored name and dates: the notice changes the status only (a pulled record often shows a one-day window).
      companyName: c.companyName,
      status,
      openDate: c.openDate,
      closeDate: c.closeDate,
      symbol: c.symbol,
      segment: undefined,
      listingExchange: 'BSE',
      offeringType: 'IPO',
      sourceKeys: bseSourceKeys(detail, shares, band, c.openDate, c.closeDate,
        istDayIso(new Date()), null, detail.ScripName),
    },
  };
}

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message} (${error.cause.message})` : error.message;
}

export async function checkPullNotice(
  target: LiveIpoTarget,
  reading: Pick<LiveExchangeReading, 'rows'>,
  deps: PullNoticeDeps,
): Promise<PullNoticeResult | null> {
  if (!target.openDate || !target.closeDate) return null;
  const stored = await deps.storedKeys(target.id);
  const own = { companyName: target.companyName, openDate: target.openDate, closeDate: target.closeDate, symbol: stored.symbol };
  const write = async (source: OpeningDaySource, status: PulledStatus, payload: OpeningDayPayload): Promise<PullNoticeResult> => {
    const outcome = await deps.writeStatus(source, payload, target.id);
    logger.warn({ companyName: target.companyName, source, status, outcome }, 'exchange states the issue is pulled');
    return { source, status, outcome };
  };

  // The board's number is the record BSE serves today; the stored one serves an issue that has left the board.
  const boardKey = reading.rows.BSE?.sourceKeys[0]?.keyValue;
  const ipoNo = boardKey ? Number(boardKey) : stored.bseIpoNo;
  let bseError: unknown = null;
  const unread: UnreadNoticeInput[] = [];
  let unstored: PullNoticeResult | null = null;
  if (ipoNo) {
    try {
      const detail = await withDeadline(deps.readBseDetail(ipoNo), deps.readTimeoutMs ?? 10_000);
      const stated = detail ? bseStatement(own, detail) : null;
      if (stated) {
        const result = await write('BSE', stated.status, stated.payload);
        if (stated.refused) await deps.recordRefusedBand?.(target.id, stated.refused);
        if (result.outcome === 'updated') return result;
        unstored = result;
      } else if (detail && !isEarlierAttempt(detail, own.openDate)) {
        unread.push({
          companyName: own.companyName,
          recordNames: [detail.ScripName],
          source: 'BSE',
          texts: [detail.Notes, detail.Remarks, detail.Public_Notices],
        });
      }
    } catch (error) {
      bseError = error;
    }
  }

  const nse = reading.rows.NSE;
  const status = nse ? nseNotice(nse) : null;
  if (nse && status) {
    const result = await write('NSE', status, {
      ...nse,
      companyName: target.companyName,
      status,
      openDate: target.openDate,
      closeDate: target.closeDate,
    });
    if (result.outcome === 'updated') return result;
    unstored ??= result;
  }
  if (unstored) {
    await deps.alertUnwritten?.({ ipoId: target.id, companyName: target.companyName, ...unstored });
  } else {
    // Nothing was written: a text that names a pull in words we do not know tells the admin (open issues only).
    if (nse) unread.push({ companyName: own.companyName, source: 'NSE', texts: [nse.companyName] });
    if (target.status === 'OPEN') for (const u of unread) await reportUnreadNotice(u, deps.unreadNotice);
  }
  // A failed BSE read is never silent: the job's exit code carries it.
  if (bseError) throw new Error(`BSE record ${ipoNo} not read: ${errorText(bseError)}`, { cause: bseError });
  return unstored;
}
