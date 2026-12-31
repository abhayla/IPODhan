/**
 * Item 7 S5 — the post-listing price job (spec docs/design/data-sourcing-pull-model.md §2.1
 * job row "Post-listing price" and "Post-listing prices: 15 minutes, 90 days, and no broker
 * feed (OD-29)"; OD-29, OD-54; findings F-150, F-155, F-162).
 *
 * Every 15 minutes in exchange market hours (09:15-15:30 IST, Mon-Fri, not an NSE holiday),
 * for each IPO with status LISTED whose listing date is inside the 90-day window (IST dates):
 * read the last traded price and write `ipos.current_price` with its as-of stamp, and (OD-246) each
 * exchange's own quote with its own as-of into `listing_performance` (the only writer of those columns).
 *
 *   Which exchange wins: NSE, then BSE — the rank the spec gives `current_price` (§1 field
 *   table row 171: NSE rank 1, BSE rank 2). BSE is read only when NSE has no price, so a
 *   mainboard stock costs one call.
 *
 *   The as-of stamp is the exchange's own time (NSE `lastUpdateTime`, BSE `Ason`), because the
 *   page labels the price with the time it was read (§2.1 "Label"). The stamp only moves forward
 *   (the writer refuses an older as-of), and an unchanged price read later still moves it.
 *
 *   The 90-day window is a window on `listing_date`, exactly as OD-29 states it: the listing day
 *   is day 1, the 90th day is the last. This job never infers a stage (#932).
 *
 *   A run where neither exchange returns a price (no symbol/no ISIN, outage, or an explicit
 *   no-such-symbol answer) writes nothing: "no price this run" is logged with its cause and
 *   the job moves on. Delisting detection — turning a no-price run into a status change — is a
 *   separate item (split from this PR by owner decision 2026-09-24; see the item 7 build card).
 *
 *   Calls (§7.4): each stock's working NSE series is cached on the row (`price_nse_series`) and
 *   asked first, so an SME trading in ST costs 1 call after its first success, not 2-4. The wake
 *   paces the calls and the run line counts them.
 */
import { offIssueScale, type DailyClose } from '@ipodhan/shared/utils/price-since-listing';
import { and, asc, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '@ipodhan/shared/db/schema';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { isAsOfTooFarInFuture, nseSeriesOrder, type QuoteOutcome } from '../scrapers/post-listing-quote.js';
import {
  BSE_ACTIVE_LIST_MIN_SCRIPS,
  classifyRunForDelisting,
  delistingCanary,
  nextDelistingState,
  type DelistingState,
  type DelistingVerdict,
  type ExchangeAnswer,
} from './delisting-strikes.js';

export const POST_LISTING_WINDOW_DAYS = 90;
export const PRICE_JOB_OPEN_IST_MINUTES = 9 * 60 + 15;
export const PRICE_JOB_CLOSE_IST_MINUTES = 15 * 60 + 30;

const IST_OFFSET_MS = 330 * 60_000;

/**
 * Exchange market hours, IST, Mon-Fri: 09:15 up to and including 15:30, so the 15:30 wake
 * reads the session's last trade. Holidays are checked by the caller (a DB read).
 */
export function isPriceJobWindowIST(now: Date): boolean {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const weekday = ist.getUTCDay();
  const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return weekday >= 1 && weekday <= 5 && minutes >= PRICE_JOB_OPEN_IST_MINUTES && minutes <= PRICE_JOB_CLOSE_IST_MINUTES;
}

/**
 * The close read: the 15:30 IST wake. The continuous session ends at 15:30, so this read's last
 * traded price is the session's last trade (NSE's official closing price is a volume-weighted
 * average published after 15:30 and is not read: the spec's window is market hours).
 */
export function isCloseReadIST(now: Date): boolean {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes() >= PRICE_JOB_CLOSE_IST_MINUTES;
}

/** The IST calendar date `days` before `now`'s IST date, as YYYY-MM-DD. */
export function istDateDaysBefore(now: Date, days: number): string {
  return istDayIso(new Date(now.getTime() - days * 86_400_000));
}

export interface PriceCandidate {
  id: string;
  companyName: string;
  symbol: string | null;
  segment: string | null;
  isin: string | null;
  listingDate: string | null;
  currentPrice: unknown;
  currentPriceUpdatedAt: unknown;
  status: string;
  nseSeries: string | null;
  /** #983: consecutive delisting reports so far, and the reads that make them up. */
  delistingStrikes?: number;
  delistingStrikeReads?: Array<{ at: string; exchange: string; detail: string }> | null;
  /** The stored end-of-day closes, for the off-scale check. */
  dailyCloses?: DailyClose[];
}

/**
 * LISTED rows whose listing date is one of the 90 IST dates that start at the listing date
 * (listing day = day 1, so the floor is EXCLUSIVE: `listing_date > today - 90`). Stalest price
 * first, so a run cut short by its deadline starts, next time, where this one stopped.
 */
export async function selectPriceCandidates(
  db: NodePgDatabase<typeof schema>,
  now: Date,
): Promise<PriceCandidate[]> {
  const t = schema.ipos;
  const today = istDayIso(now);
  const from = istDateDaysBefore(now, POST_LISTING_WINDOW_DAYS);
  const rows = await db
    .select({
      id: t.id,
      companyName: t.companyName,
      symbol: t.symbol,
      segment: t.segment,
      isin: t.isin,
      listingDate: t.listingDate,
      currentPrice: t.currentPrice,
      currentPriceUpdatedAt: t.currentPriceUpdatedAt,
      status: t.status,
      nseSeries: t.priceNseSeries,
      delistingStrikes: t.delistingStrikes,
      delistingStrikeReads: t.delistingStrikeReads,
    })
    .from(t)
    // §9.2 item 23: a hidden row is not walked.
    .where(and(eq(t.status, 'LISTED'), gt(t.listingDate, from), lte(t.listingDate, today), isNull(t.hiddenAt)))
    // #1310: ordered by the LAST ATTEMPT, not the last successful price. A row that never
    // prices (no symbol, delisted read, timeout) still gets a `priceLastAttemptAt` stamp every
    // run it is walked, so it moves to the BACK of the queue like any other attempted row —
    // it no longer pins the front forever and starves the priceable rows behind it.
    .orderBy(sql`${t.priceLastAttemptAt} asc nulls first`, asc(t.id));
  return rows.map((r) => ({
    ...r,
    listingDate: r.listingDate == null ? null : String(r.listingDate),
    status: String(r.status),
  })) as PriceCandidate[];
}

/** The row-state columns the job keeps (the cached working series). Only changed keys are sent. */
export interface PriceStatePatch {
  nseSeries?: string;
}

export type PriceQuote = Extract<QuoteOutcome, { kind: 'price' }>;

export type PriceWriteOutcome = 'updated' | 'confirmed' | 'unchanged' | 'stale';

export interface PriceJobDeps {
  now: Date;
  candidates: PriceCandidate[];
  readNse: (symbol: string, segment: string | null, cachedSeries: string | null) => Promise<QuoteOutcome>;
  readBse: (scripCode: string) => Promise<QuoteOutcome>;
  /** ISIN -> BSE scrip code, from BSE's active-scrip list. Called at most once per run, only when needed. */
  loadBseScrips: () => Promise<Map<string, string>>;
  readDailyCloses?: (ipoId: string) => Promise<DailyClose[]>;
  writePrice: (c: PriceCandidate, q: Extract<QuoteOutcome, { kind: 'price' }>) => Promise<PriceWriteOutcome>;
  writeState: (c: PriceCandidate, patch: PriceStatePatch) => Promise<void>;
  /** OD-246: the per-exchange quotes for `listing_performance`; best-effort, never the candidate's outcome. */
  writeQuotes?: (c: PriceCandidate, quotes: { nse?: PriceQuote; bse?: PriceQuote }) => Promise<void>;
  /** #1310: stamps `priceLastAttemptAt` on EVERY candidate this run actually attempted. */
  writeAttempt: (c: PriceCandidate, at: Date) => Promise<void>;
  /** #983: persist the delisting count; `delistAt` set = the third strike, status becomes DELISTED. */
  writeDelisting?: (c: PriceCandidate, next: DelistingState, delistAt: Date | null) => Promise<void>;
  log: (line: string, fields: Record<string, unknown>) => void;
  /** Epoch ms after which no new IPO is started (keeps the run inside the shared `live` lock's TTL). */
  deadlineAt?: number;
  clock?: () => number;
}

export interface PriceJobSummary {
  candidates: number;
  updated: string[];
  confirmed: string[];
  unchanged: string[];
  stale: string[];
  noPrice: string[];
  refused: string[];
  notReached: string[];
  calls: { nse: number; bse: number; bseList: number; total: number };
  /** 2A.4: BSE price requests made, those it did not answer, and a failed scrip-list fetch. */
  bseAccess: BseAccess;
  /** #983: per-IPO delisting reading this run, by name. */
  delisting: { strikes: string[]; noSuchSymbol: string[]; voided: string[]; delisted: string[]; reset: string[] };
}

type Verdict = 'price' | 'no-symbol' | 'refused' | 'unknown';

/**
 * Round 5 (Tier A MAJOR 1 + MAJOR 2): a price answer is never written on trust alone.
 * Refused (no write) when the as-of is more than 5 minutes ahead of now, when the as-of
 * predates the listing (#987 follow-up: only a future skew was refused, so a stock with a
 * cached/stale quote endpoint could take a price dated years before it ever listed — the
 * reviewer's probe was an IPO listed 2026-09-20, no stored ISIN, that took an NSE price
 * stamped 15-Jun-2019), or when the exchange's own ISIN disagrees with the stored one. A
 * null stored ISIN is never compared (F-160: 121 of 129 in-window IPOs have none) but is
 * still logged so the gap is visible.
 */
export function guardPriceRead(
  c: PriceCandidate,
  q: Extract<QuoteOutcome, { kind: 'price' }>,
  now: Date,
): { ok: true; isinNote: string | null } | { ok: false; reason: string } {
  if (isAsOfTooFarInFuture(q.asOf, now)) {
    return {
      ok: false,
      reason: `as-of ${q.asOfText} (${q.asOf.toISOString()}) is more than 5 minutes ahead of now (${now.toISOString()})`,
    };
  }
  if (c.listingDate) {
    const asOfIstDate = istDayIso(q.asOf);
    if (asOfIstDate < c.listingDate) {
      return {
        ok: false,
        reason: `as-of ${q.asOfText} (${q.asOf.toISOString()}, IST date ${asOfIstDate}) is before the listing date ${c.listingDate} — can't belong to this listing`,
      };
    }
  }
  if (offIssueScale(c.dailyCloses ?? [], q.price, { listingDate: c.listingDate, today: istDayIso(now) })) {
    return { ok: false, reason: `price ${q.price} is a move no price band allows from the stored closes: share basis unknown` };
  }
  if (q.isin) {
    if (c.isin) {
      if (c.isin !== q.isin) {
        return { ok: false, reason: `ISIN mismatch: stored ${c.isin}, ${q.exchange} answered ${q.isin}` };
      }
      return { ok: true, isinNote: null };
    }
    return { ok: true, isinNote: `stored ISIN is null; ${q.exchange} answered ${q.isin} (not compared, F-160)` };
  }
  return { ok: true, isinNote: null };
}

export interface BseAccess {
  asked: number;
  unanswered: number;
  /** Why the scrip list could not be fetched; without it no price is asked at all. */
  listError: string | null;
  lastDetail: string | null;
}

export interface PriceJobExitDecision {
  code: 0 | 1;
  reason: string;
}

/**
 * #1310 round 2 (MINOR-3): the wake's exit-code rule, pulled out of `runPostListingPriceWake`
 * as a pure function so it is unit-testable without a lock/DB/redis wire-up. Exit 1 ONLY when
 * the run walked every candidate it could reach this run (notReached === 0 — no deadline hit)
 * and still refused all of them with zero priced: a real outage. A deadline hit is EXPECTED on
 * a full rotation and is never itself a failure signal — every row is reached over successive
 * runs via `priceLastAttemptAt` ordering. A non-zero exit always carries its own reason
 * (signal-ownership.md R6); a zero exit still carries a `reason` string so a caller can log it
 * unconditionally.
 *
 * 2A.4: a BSE that answered none of the run's requests also fails the run, even when NSE priced
 * every row. Some unanswered, or no BSE request at all, does not.
 */
export function decidePriceJobExit(params: { refused: number; priced: number; notReached: number; bse?: BseAccess }): PriceJobExitDecision {
  const { refused, priced, notReached, bse } = params;
  if (bse && bse.asked > 0 && bse.unanswered === bse.asked) {
    return { code: 1, reason: `BSE refused every price request this run (${bse.unanswered} of ${bse.asked}): ${bse.lastDetail}` };
  }
  if (bse && bse.asked === 0 && bse.listError) {
    return { code: 1, reason: `BSE refused the scrip list, so no BSE price could be asked: ${bse.listError}` };
  }
  if (refused > 0 && priced === 0 && notReached === 0) {
    return { code: 1, reason: `every reached candidate this run was refused (outage) and none priced` };
  }
  if (notReached > 0) {
    return { code: 0, reason: `deadline reached with ${notReached} candidate(s) not attempted this run — they lead next run via priceLastAttemptAt` };
  }
  return { code: 0, reason: 'no zero-priced outage and no deadline hit this run' };
}

export async function runPostListingPriceJob(deps: PriceJobDeps): Promise<PriceJobSummary> {
  const summary: PriceJobSummary = {
    candidates: deps.candidates.length,
    updated: [], confirmed: [], unchanged: [], stale: [], noPrice: [],
    refused: [], notReached: [],
    calls: { nse: 0, bse: 0, bseList: 0, total: 0 },
    bseAccess: { asked: 0, unanswered: 0, listError: null, lastDetail: null },
    delisting: { strikes: [], noSuchSymbol: [], voided: [], delisted: [], reset: [] },
  };
  const delistingRows: Array<{ c: PriceCandidate; group: string; verdict: DelistingVerdict; nseAsked: boolean; exchange: string; detail: string }> = [];
  let bseScrips: Map<string, string> | null = null;
  let bseListFailed: string | null = null;
  const clock = deps.clock ?? (() => Date.now());
  const scripFor = async (isin: string): Promise<{ code: string | null; failed: string | null }> => {
    if (!bseScrips && !bseListFailed) {
      summary.calls.bseList++;
      try {
        bseScrips = await deps.loadBseScrips();
        // #983: a short list is a truncated fetch; "not in the list" would then mean nothing.
        if (bseScrips.size < BSE_ACTIVE_LIST_MIN_SCRIPS) {
          bseListFailed = `BSE active list truncated: ${bseScrips.size} scrips (< ${BSE_ACTIVE_LIST_MIN_SCRIPS})`;
        }
      } catch (error) {
        bseListFailed = error instanceof Error ? error.message : String(error);
        summary.bseAccess.listError = bseListFailed;
      }
    }
    if (bseListFailed) return { code: null, failed: bseListFailed };
    return { code: bseScrips!.get(isin) ?? null, failed: null };
  };

  const askBse = async (code: string): Promise<QuoteOutcome> => {
    const q = await deps.readBse(code);
    summary.calls.bse += q.calls;
    summary.bseAccess.asked++;
    if (q.kind === 'refused' && q.noAnswer) {
      summary.bseAccess.unanswered++;
      summary.bseAccess.lastDetail = q.detail;
    }
    return q;
  };

  for (const c of deps.candidates) {
    const name = c.companyName;
    if (deps.deadlineAt !== undefined && clock() >= deps.deadlineAt) {
      summary.notReached.push(name);
      continue;
    }

    // Round 5 (Tier A MINOR 6): one candidate's own bug (a throwing dependency, an
    // unexpected shape) must never abort the rest of the run — it is refused, logged by
    // name and cause, and the loop moves on to the next candidate.
    let nseAnswer: ExchangeAnswer = 'not-asked';
    let bseAnswer: ExchangeAnswer = 'not-asked';
    let priced = false;
    let reportDetail = '';
    let reportExchange = '';
    // #1310: called on every branch this candidate actually reaches (priced, no-price,
    // refused, unexpected error) — never on the deadline branch above, which never touched
    // this row. Best-effort: a stamp failure is logged and swallowed, never allowed to
    // surface as this candidate's own outcome (same non-fatal contract as the series-state
    // write below).
    const stampAttempt = async () => {
      try {
        await deps.writeAttempt(c, deps.now);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        deps.log(`post-listing price: ${name} attempt-stamp write failed (non-fatal): ${detail}`, {
          ipoId: c.id, reason: 'attempt-stamp-failed', error: detail,
        });
      }
    };
    try {
      c.dailyCloses = (await deps.readDailyCloses?.(c.id)) ?? [];
      // NSE first (§1 rank 1), the cached working series asked first.
      let nseVerdict: Verdict = 'unknown';
      let nseDetail = 'no NSE symbol stored, NSE not asked';
      let nse: QuoteOutcome | null = null;
      if (c.symbol) {
        nse = await deps.readNse(c.symbol, c.segment, c.nseSeries);
        summary.calls.nse += nse.calls;
        nseVerdict = nse.kind === 'delisted' ? 'no-symbol' : nse.kind;
        nseDetail = nse.kind === 'price' ? `series ${nse.series}` : nse.detail;
        nseAnswer = nse.kind;
        if (nse.kind === 'delisted') { reportExchange = 'NSE'; reportDetail = nse.detail; }
      }
      let winner: Extract<QuoteOutcome, { kind: 'price' }> | null = null;
      let isinNote: string | null = null;
      if (nse?.kind === 'price') {
        const guard = guardPriceRead(c, nse, deps.now);
        // `guard.ok ? ... : guard.reason` fails to narrow under scraper's
        // `strict: false` (TS2339 x3, #987 follow-up): the discriminated union
        // isn't narrowed in the `else` branch without strict null checks. An
        // explicit `=== false` check narrows correctly either way.
        if (guard.ok === false) {
          nseVerdict = 'refused';
          nseAnswer = 'refused';
          nseDetail = guard.reason;
          deps.log(`post-listing price: ${name} NSE read refused — ${guard.reason}`, { ipoId: c.id, exchange: 'NSE', reason: guard.reason });
        } else {
          winner = nse;
          isinNote = guard.isinNote;
        }
      }

      // BSE only when NSE has no price. No ISIN -> no scrip code -> BSE is UNKNOWN for this run.
      let bseVerdict: Verdict = 'unknown';
      let bseDetail = 'no ISIN stored, so no BSE scrip code: BSE unknown';
      // #983 (F-160): no stored ISIN, but NSE's own delisting answer carries one, so BSE can be asked.
      const isin = c.isin ?? (nse?.kind === 'delisted' ? nse.isin ?? null : null);
      if (!winner && isin) {
        const scrip = await scripFor(isin);
        if (scrip.failed) {
          bseVerdict = 'refused';
          bseAnswer = 'refused';
          bseDetail = `BSE active list failed: ${scrip.failed}`;
        } else if (!scrip.code) {
          bseVerdict = 'no-symbol';
          bseAnswer = 'no-symbol';
          bseDetail = `ISIN ${isin} is not in BSE's active list (not listed on BSE)`;
        } else {
          const bse = await askBse(scrip.code);
          bseVerdict = bse.kind === 'delisted' ? 'no-symbol' : bse.kind;
          bseAnswer = bse.kind;
          if (bse.kind === 'delisted' && !reportExchange) { reportExchange = 'BSE'; reportDetail = `scrip ${scrip.code}: ${bse.detail}`; }
          bseDetail = bse.kind === 'price' ? `scrip ${scrip.code}` : `scrip ${scrip.code}: ${bse.detail}`;
          if (bse.kind === 'price') {
            const guard = guardPriceRead(c, bse, deps.now);
            if (guard.ok === false) {
              bseVerdict = 'refused';
              bseAnswer = 'refused';
              bseDetail = guard.reason;
              deps.log(`post-listing price: ${name} BSE read refused — ${guard.reason}`, { ipoId: c.id, exchange: 'BSE', reason: guard.reason });
            } else {
              winner = bse;
              isinNote = guard.isinNote;
            }
          }
        }
      }

      // OD-246: both exchanges' quotes feed listing_performance, each with its own as-of. NSE won, so
      // BSE is read as well when its scrip code is known; a failed or refused BSE read only means no
      // BSE quote this run. The delisting verdict above is unchanged: bseAnswer stays 'not-asked'.
      const quotes: { nse?: PriceQuote; bse?: PriceQuote } = {
        nse: winner?.exchange === 'NSE' ? winner : undefined,
        bse: winner?.exchange === 'BSE' ? winner : undefined,
      };
      if (winner?.exchange === 'NSE' && isin && deps.writeQuotes) {
        try {
          const scrip = await scripFor(isin);
          if (scrip.code) {
            const bse = await askBse(scrip.code);
            if (bse.kind === 'price' && guardPriceRead(c, bse, deps.now).ok === true) quotes.bse = bse;
          }
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          deps.log(`post-listing price: ${name} BSE quote read failed (non-fatal): ${detail}`, { ipoId: c.id, reason: 'bse-quote-failed', error: detail });
        }
      }

      if (winner) {
        priced = true;
        const outcome = await deps.writePrice(c, winner);
        summary[outcome].push(name);
        // The price write already landed and is already counted above (`summary[outcome]`).
        // A failure in this follow-up state write must not fall into the candidate's outer
        // catch, which would push the same stock into `summary.refused` too -- double-counting
        // a stock that got its price written (#987 follow-up: "the run summary counts the
        // stock twice"). Logged and swallowed; the cached series is just a call-count
        // optimization, not correctness-bearing.
        if (winner.exchange === 'NSE' && winner.series && winner.series !== c.nseSeries) {
          try {
            await deps.writeState(c, { nseSeries: winner.series });
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            deps.log(`post-listing price: ${name} price ${outcome} but series-state write failed (non-fatal): ${detail}`, {
              ipoId: c.id, reason: 'state-write-failed', error: detail,
            });
          }
        }
        deps.log(
          `post-listing price: ${name} ${outcome} ${winner.exchange} ${winner.price} as of ${winner.asOfText}${isinNote ? ` (${isinNote})` : ''}`,
          { ipoId: c.id, exchange: winner.exchange, price: winner.price, asOf: winner.asOf.toISOString(), outcome, series: winner.series ?? null, isinNote },
        );
        if (deps.writeQuotes) {
          try {
            await deps.writeQuotes(c, quotes);
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            deps.log(`post-listing price: ${name} quote write failed (non-fatal): ${detail}`, { ipoId: c.id, reason: 'quote-write-failed', error: detail });
          }
        }
        await stampAttempt();
        continue;
      }

      if (nseVerdict === 'refused' || bseVerdict === 'refused') {
        summary.refused.push(name);
        deps.log(`post-listing price: ${name} no price (outage) — NSE ${nseVerdict}: ${nseDetail}; BSE ${bseVerdict}: ${bseDetail}`, {
          ipoId: c.id, reason: 'refused', nse: nseDetail, bse: bseDetail,
        });
        await stampAttempt();
        continue;
      }
      summary.noPrice.push(name);
      deps.log(
        `post-listing price: ${name} no price this run — NSE ${nseVerdict}: ${nseDetail}; BSE ${bseVerdict}: ${bseDetail}`,
        { ipoId: c.id, reason: 'no-price', nse: nseVerdict, bse: bseVerdict },
      );
      await stampAttempt();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (!priced) nseAnswer = 'refused';
      summary.refused.push(name);
      deps.log(`post-listing price: ${name} refused — unexpected error, run continues: ${detail}`, { ipoId: c.id, reason: 'unexpected-error', error: detail });
      await stampAttempt();
    } finally {
      // `finally`, because every branch above ends in `continue`: a price read must still reach the
      // count (it is the only thing that resets it).
      delistingRows.push({
        c,
        group: nseSeriesOrder(c.segment, c.nseSeries)[0],
        verdict: classifyRunForDelisting({ priced, nse: nseAnswer, bse: bseAnswer }),
        nseAsked: nseAnswer !== 'not-asked',
        exchange: reportExchange,
        detail: reportDetail,
      });
    }
  }

  // #983: the run canary, then the persisted count. A voided STRIKE is UNKNOWN for this run.
  const voided = delistingCanary(delistingRows);
  for (const [group, g] of voided) {
    deps.log(
      `post-listing price: delisting canary — series ${group}: ${g.bad} of ${g.asked} asked IPOs answered delisted/no-such-symbol (limit ${g.limit}); every delisting report in this series is voided this run`,
      { reason: 'delisting-canary', series: group, asked: g.asked, bad: g.bad, limit: g.limit },
    );
  }
  for (const r of delistingRows) {
    let verdict = r.verdict;
    if (verdict === 'STRIKE' && voided.has(r.group)) {
      verdict = 'UNKNOWN';
      summary.delisting.voided.push(r.c.companyName);
    }
    if (verdict === 'NO_SUCH_SYMBOL') summary.delisting.noSuchSymbol.push(r.c.companyName);
    if (!deps.writeDelisting) continue;
    const prev: DelistingState = { strikes: r.c.delistingStrikes ?? 0, reads: r.c.delistingStrikeReads ?? [] };
    const t = nextDelistingState(prev, verdict, { at: deps.now, exchange: r.exchange, detail: r.detail });
    if (!t.changed) continue;
    try {
      await deps.writeDelisting(r.c, t.next, t.delistAt);
      if (verdict === 'OK') summary.delisting.reset.push(r.c.companyName);
      if (verdict === 'STRIKE') summary.delisting.strikes.push(r.c.companyName);
      if (t.delistAt) summary.delisting.delisted.push(r.c.companyName);
      deps.log(
        t.delistAt
          ? `post-listing price: ${r.c.companyName} DELISTED — ${t.next.strikes} consecutive delisting reports (${t.next.reads.map((x) => `${x.exchange} ${x.at}`).join(', ')}); price job stops for it`
          : `post-listing price: ${r.c.companyName} delisting count ${prev.strikes} -> ${t.next.strikes}${verdict === 'STRIKE' ? ` (${r.exchange}: ${r.detail})` : ' (a price read resets it)'}`,
        { ipoId: r.c.id, reason: 'delisting', verdict, strikes: t.next.strikes, delisted: Boolean(t.delistAt) },
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      deps.log(`post-listing price: ${r.c.companyName} delisting-count write failed: ${detail}`, { ipoId: r.c.id, reason: 'delisting-write-failed', error: detail });
    }
  }
  summary.calls.total = summary.calls.nse + summary.calls.bse + summary.calls.bseList;
  return summary;
}
