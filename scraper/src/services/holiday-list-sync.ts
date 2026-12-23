/**
 * Keeps market_holidays equal to the exchanges' own list with no hand-run tool (E-holiday-list-wrong).
 *
 * Two inputs per year: the typed exchange notices (scripts/lib/exchange-holiday-lists.mjs) and NSE's
 * live answer, which publishes the current year only and is where a mid-year circular shows first.
 *
 *   live list that holds every notice date  -> the live list is the target
 *   live list that LACKS a notice date      -> disagreement: write nothing, tell the owner
 *   no live list, a notice date not stored  -> the notices are the target
 *   no live list, all notice dates stored   -> nothing to do (an added circular day is not retired)
 *   no notices, live list                   -> live is the target; a big plan still needs a person
 *   no notices, no live list                -> awaited: write nothing; a current year, or next year
 *                                              after NEXT_YEAR_LIST_DUE_MMDD, is told to the owner
 *
 * Checking and telling always run. Writing needs ENABLE_HOLIDAY_LIST_SYNC (§GATE).
 */
import {
  exchangeHolidays,
  NEXT_YEAR_LIST_DUE_MMDD,
} from '../../../scripts/lib/exchange-holiday-lists.mjs';
import { compareYearToNse, interpretNseHolidayAnswer } from '../../../scripts/lib/nse-holiday-calendar.mjs';
import {
  readTradingRowsForYear,
  reconcileMarketHolidayYear,
  type NseFetchResult,
} from './market-holidays-reconcile.js';

export interface Holiday {
  date: string;
  description: string;
}

export interface HolidayTarget {
  /** null = nothing to write for this year. */
  holidays: Holiday[] | null;
  /** True when the exchange notices back the target, so a large correction may apply unattended. */
  noticeBacked: boolean;
  /** A sentence for the owner, or null when nothing is wrong. */
  warning: string | null;
}

export function chooseHolidayTarget(input: {
  year: number;
  todayIst: string;
  answer: NseFetchResult;
  storedDates: readonly string[];
}): HolidayTarget {
  const { year, todayIst, answer, storedDates } = input;
  const notices = exchangeHolidays(year) as Holiday[] | null;
  const parsed = answer.ok
    ? (interpretNseHolidayAnswer(answer.body, year) as { state: string; holidays?: Holiday[] })
    : null;
  const live = parsed?.state === 'list' ? parsed.holidays! : null;
  const nothing = (warning: string | null): HolidayTarget => ({ holidays: null, noticeBacked: false, warning });

  if (live && notices) {
    const dropped = compareYearToNse(live.map((h) => h.date), notices).missing;
    if (dropped.length > 0) {
      return nothing(
        `NSE's live ${year} holiday list lacks ${dropped.join(', ')}, which the exchange notices list. Nothing changed; read the newest circular and update scripts/lib/exchange-holiday-lists.mjs.`
      );
    }
    return { holidays: live, noticeBacked: true, warning: null };
  }
  if (live) return { holidays: live, noticeBacked: false, warning: null };
  if (notices) {
    const missing = compareYearToNse([...storedDates], notices).missing;
    return missing.length > 0 ? { holidays: notices, noticeBacked: true, warning: null } : nothing(null);
  }
  const currentYear = Number(todayIst.slice(0, 4));
  const due = year === currentYear || (year === currentYear + 1 && todayIst.slice(5) >= NEXT_YEAR_LIST_DUE_MMDD);
  return nothing(
    due ? `The ${year} trading-holiday list is missing: no exchange notice is recorded and NSE's live list has none.` : null
  );
}

type SyncDb = Parameters<typeof reconcileMarketHolidayYear>[0]['db'];

export async function syncHolidayLists(input: {
  db: SyncDb;
  todayIst: string;
  apply: boolean;
  fetchAnswer: () => Promise<NseFetchResult>;
  onChanged: () => Promise<void>;
  warn: (message: string, dedupeKey: string) => void;
  log: (line: string) => void;
}): Promise<{ changedYears: number[] }> {
  const { db, todayIst, apply, warn, log } = input;
  const answer = await input.fetchAnswer();
  const currentYear = Number(todayIst.slice(0, 4));
  const changedYears: number[] = [];

  for (const year of [currentYear, currentYear + 1]) {
    const storedDates = (await readTradingRowsForYear(db, year)).map((r) => r.date);
    const target = chooseHolidayTarget({ year, todayIst, answer, storedDates });
    if (target.warning) warn(target.warning, `holiday-list:${year}:${todayIst}`);
    const notices = exchangeHolidays(year) as Holiday[] | null;
    if (!target.holidays) {
      // Disagreement or awaited: still name stored rows that differ from the notices.
      if (notices && storedDates.length > 0) {
        const { missing, extra } = compareYearToNse(storedDates, notices);
        if (missing.length || extra.length) log(`${year}: stored differs from notices; missing ${missing.join(',') || '-'}; extra ${extra.join(',') || '-'}`);
      }
      continue;
    }

    const run = (write: boolean, acceptPlan?: string) =>
      reconcileMarketHolidayYear({ db, year, apply: write, holidays: target.holidays!, acceptPlan, log });
    const plan = await run(false);
    if (plan.actions.length === 0) continue;
    const differs = `market_holidays ${year} differs from the exchange list by ${plan.actions.length} change(s)`;
    if (!apply) {
      warn(`${differs}. Writing is off (ENABLE_HOLIDAY_LIST_SYNC).`, `holiday-list:${year}:${todayIst}`);
      continue;
    }
    const done = await run(true, target.noticeBacked ? plan.planSha : undefined);
    if (done.applied) changedYears.push(year);
    else warn(`${differs} and was not written: ${done.cause}`, `holiday-list:${year}:${todayIst}`);
  }

  if (changedYears.length > 0) await input.onChanged();
  return { changedYears };
}
