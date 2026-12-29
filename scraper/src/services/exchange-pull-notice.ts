/**
 * W1-09 (requirement 1.9): show a postponed or withdrawn OPEN issue within one live wake. Only a status the exchange
 * states is written: BSE's own notes on the IPO's record, or NSE's status text / name suffix on its current list.
 * An IPO that is missing from a list changes nothing and gives one report line. The write goes through the OD-87
 * writer, so admin holds, IPO locks and the consolidation status rules apply.
 *
 * The BSE record is read by IPO number, not picked from the board: a pulled issue can leave the board.
 */
import {
  bseSourceKeys,
  classifyWithdrawalText,
  parsePriceBand,
  type BSEDetailRow,
} from '../scrapers/bse-api-scraper.js';
import type { OpeningDayPayload, OpeningDaySource, OpeningDayWriteOutcome } from '../scheduler/opening-day-discovery.js';
import type { ScrapedIPO } from '../utils/validators.js';
import { foldCompanyIdentity } from '@ipodhan/shared/utils/company-identity-fold';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';

export type PulledStatus = 'WITHDRAWN' | 'POSTPONED';

/** A stored OPEN IPO. */
export interface PullNoticeCandidate {
  id: string;
  companyName: string;
  symbol: string | null;
  segment: OpeningDayPayload['segment'] | null;
  openDate: string;
  closeDate: string;
  /** `ipos.bse_ipo_no` (the ACTIVE BSE_IPO_NO key, OD-85); null = not on BSE. */
  bseIpoNo: number | null;
}

export interface PullNoticeDeps {
  readBseDetail: (ipoNo: number) => Promise<BSEDetailRow | null>;
  writeRow: (source: OpeningDaySource, payload: OpeningDayPayload) => Promise<OpeningDayWriteOutcome>;
  /** IPO numbers on the BSE board in this run; null when the board was not read. */
  bseBoardIpoNos: ReadonlySet<number> | null;
  /** NSE current-issue list of this run; null when it was not read. */
  nseList: readonly ScrapedIPO[] | null;
  readTimeoutMs?: number;
}

export interface PullNoticeSummary {
  written: Array<{ companyName: string; source: OpeningDaySource; status: PulledStatus; outcome: OpeningDayWriteOutcome }>;
  /** One line per IPO missing from its exchange list with no stated notice. */
  report: string[];
  failures: string[];
}

/** NSE puts the notice at the end of the company name ("… Limited-Issue postponed", F-127). */
const NSE_NAME_NOTICE = /\s*[-–—]\s*issue\s+(postponed|withdrawn)\s*$/i;

function nseNotice(row: ScrapedIPO): PulledStatus | null {
  if (row.status === 'WITHDRAWN' || row.status === 'POSTPONED') return row.status;
  const suffix = NSE_NAME_NOTICE.exec(row.companyName ?? '')?.[1];
  return suffix ? (suffix.toUpperCase() as PulledStatus) : null;
}

function nseRowFor(c: PullNoticeCandidate, list: readonly ScrapedIPO[]): ScrapedIPO | undefined {
  const symbol = c.symbol?.trim().toUpperCase();
  const name = foldCompanyIdentity(c.companyName);
  return list.find(
    (r) =>
      (symbol && r.symbol?.trim().toUpperCase() === symbol) ||
      foldCompanyIdentity((r.companyName ?? '').replace(NSE_NAME_NOTICE, '')) === name,
  );
}

function bseStatement(
  c: PullNoticeCandidate,
  detail: BSEDetailRow,
): { status: PulledStatus; payload: OpeningDayPayload } | null {
  const names = [c.companyName, detail.ScripName];
  const notes = [detail.Notes, detail.Remarks, detail.Public_Notices].map((n) => classifyWithdrawalText(n, names));
  // Withdrawn wins: an issue that is both postponed and later withdrawn is dead.
  const status = notes.includes('WITHDRAWN') ? 'WITHDRAWN' : notes.includes('POSTPONED') ? 'POSTPONED' : null;
  if (!status) return null;
  const shares = parseInt(String(detail.Issue_Size_No_of_shares || '0').replace(/[,\s]/g, ''), 10);
  return {
    status,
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
      sourceKeys: bseSourceKeys(detail, shares, parsePriceBand(detail.Price_Band || ''), c.openDate, c.closeDate,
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

export async function checkExchangePullNotices(
  candidates: readonly PullNoticeCandidate[],
  deps: PullNoticeDeps,
): Promise<PullNoticeSummary> {
  const summary: PullNoticeSummary = { written: [], report: [], failures: [] };

  const write = async (source: OpeningDaySource, status: PulledStatus, payload: OpeningDayPayload) => {
    const outcome = await deps.writeRow(source, payload);
    summary.written.push({ companyName: payload.companyName, source, status, outcome });
  };
  const missing = (c: PullNoticeCandidate, where: string) =>
    summary.report.push(`${c.companyName}: not on the ${where}; no notice stated, status kept`);

  for (const c of candidates) {
    const onBse = c.bseIpoNo != null;
    try {
      if (onBse) {
        const detail = await withDeadline(deps.readBseDetail(c.bseIpoNo!), deps.readTimeoutMs ?? 20_000);
        const stated = detail ? bseStatement(c, detail) : null;
        if (stated) {
          await write('BSE', stated.status, stated.payload);
          continue;
        }
      }
      const nse = deps.nseList ? nseRowFor(c, deps.nseList) : undefined;
      const status = nse ? nseNotice(nse) : null;
      if (status) {
        await write('NSE', status, {
          companyName: c.companyName,
          status,
          openDate: c.openDate,
          closeDate: c.closeDate,
          symbol: nse!.symbol ?? c.symbol,
          segment: c.segment ?? undefined,
          listingExchange: 'NSE',
          offeringType: 'IPO',
          sourceKeys: nse!.sourceKeys ?? [],
        });
        continue;
      }
      if (onBse && deps.bseBoardIpoNos && !deps.bseBoardIpoNos.has(c.bseIpoNo!)) missing(c, 'BSE board');
      else if (!onBse && deps.nseList && !nse) missing(c, 'NSE current-issue list');
    } catch (error) {
      summary.failures.push(`${onBse ? 'BSE' : 'NSE'} ${c.companyName}: ${errorText(error)}`);
    }
  }
  return summary;
}
