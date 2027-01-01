/** Is an empty exchange issue list (NSE's, BSE's) a quiet day or a failed read? */
import { istDateIso, istMinutesOfDay } from '../scheduler/due-step-cycle.js';
import { readNseIssueRecords } from './nse-issue-records.js';

export interface NseIssueRecord {
  companyName: string;
  offeringType: string | null;
  status: string;
  listingExchanges: ('NSE' | 'BSE')[] | null;
  openDate: string | null;
  closeDate: string | null;
  /** NSE itself supplied the stored open date, so it has listed this issue. */
  nseGaveOpenDate: boolean;
}

const BIDDING_STARTS_IST_MINUTES = 10 * 60;
const PULLED = new Set(['WITHDRAWN', 'POSTPONED']);

/**
 * The rows NSE's current or upcoming list must carry at `now`. NSE has no upcoming
 * list for SME issues, so an issue only another source announced is not expected
 * until it is bidding; NSE drops an issue at the IST midnight after its close day.
 */
export function issuesExpectedOnNseList(rows: NseIssueRecord[], now: Date): NseIssueRecord[] {
  const today = istDateIso(now);
  const biddingStarted = istMinutesOfDay(now) >= BIDDING_STARTS_IST_MINUTES;
  return rows.filter((row) => {
    if (row.offeringType !== 'IPO' && row.offeringType !== 'FPO') return false;
    if (PULLED.has(row.status)) return false;
    if (!row.nseGaveOpenDate && !row.listingExchanges?.includes('NSE')) return false;
    const { openDate, closeDate } = row;
    if (!openDate || (closeDate ? closeDate < today : openDate < today && row.status !== 'OPEN')) return false;
    if (row.nseGaveOpenDate) return true;
    return openDate < today || (openDate === today && biddingStarted);
  });
}

/** The rows BSE's issue board must carry at `now`: those bidding on BSE. */
export function issuesExpectedOnBseList(rows: NseIssueRecord[], now: Date): NseIssueRecord[] {
  const today = istDateIso(now);
  const biddingStarted = istMinutesOfDay(now) >= BIDDING_STARTS_IST_MINUTES;
  return rows.filter((row) => {
    if (row.offeringType !== 'IPO' && row.offeringType !== 'FPO') return false;
    if (PULLED.has(row.status) || !row.listingExchanges?.includes('BSE')) return false;
    const { openDate, closeDate } = row;
    if (!openDate || (closeDate ? closeDate < today : openDate < today && row.status !== 'OPEN')) return false;
    return openDate < today || (openDate === today && biddingStarted);
  });
}

async function checkEmptyList(
  exchange: 'NSE' | 'BSE',
  expectedOnList: (rows: NseIssueRecord[], now: Date) => NseIssueRecord[],
  now: Date
): Promise<string | null> {
  let expected: NseIssueRecord[];
  try {
    expected = expectedOnList(await readNseIssueRecords(istDateIso(now)), now);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `${exchange} returned no IPO rows, and our record could not be checked: ${message}`;
  }
  if (expected.length === 0) return null;
  return `${exchange} returned no IPO rows, though it should be listing: ${expected.map((row) => row.companyName).join(', ')}`;
}

/** Null when the empty list is believable; otherwise why the read failed. */
export async function checkEmptyNseList(now: Date): Promise<string | null> {
  return checkEmptyList('NSE', issuesExpectedOnNseList, now);
}

export async function checkEmptyBseList(now: Date): Promise<string | null> {
  return checkEmptyList('BSE', issuesExpectedOnBseList, now);
}
