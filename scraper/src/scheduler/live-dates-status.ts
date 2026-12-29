/**
 * Requirement 1.8 (D208, row W1-08): the live job reads the two exchange LISTS and shows a changed open
 * or close date of an open IPO within one wake. Only stored rows are touched: nothing is created, and
 * the only fields written are openDate and closeDate, through the same identity, lock, admin-hold and
 * consolidation door the opening-day check uses (`createOpeningDayWriter`).
 *
 * The IPO's own exchange counts first. A date an admin set is replaced only through the OD-106 override
 * (`applyExchangeOverride`), which alerts.
 *
 * Postponed and withdrawn (requirement 1.9) plug into `onTarget`: it is called once per open IPO with
 * what each exchange list said for it, including nothing at all.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import type { ScrapedIPO } from '../utils/validators.js';
import type { BSEListRow } from '../scrapers/bse-api-scraper.js';
import { logger } from '../utils/logger.js';
import type { HeldFieldAnswers } from '../services/field-plan-walk.js';
import { refusesOneDayWindow, reportRefusedWindow } from '../services/one-day-exchange-window.js';
import type { RecordFacts } from './live-dates-name-proof.js';
import { listRowPayload, type OpeningDayPayload, type OpeningDaySource, type OpeningDayWriteOutcome } from './opening-day-discovery.js';

export const LIVE_DATE_FIELDS = ['openDate', 'closeDate'] as const;
export type LiveDateField = (typeof LIVE_DATE_FIELDS)[number];

/** The whole step shares the live job's 3.5 minute deadline with the subscription reads. */
export const LIVE_DATES_BUDGET_MS = 60_000;

/**
 * 10:00 up to 18:59 IST. The live wake runs every 30 minutes, so exactly one wake falls after 18:30:
 * the one more reading D208 asks for.
 */
export function isLiveDatesWindowIST(now: Date): boolean {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(now)
    .split(':')
    .map(Number);
  const minutes = h * 60 + m;
  return minutes >= 10 * 60 && minutes < 19 * 60;
}

/** A stored IPO that is open today (or closed today: an extension is often announced on the close day). */
export interface LiveIpoTarget {
  id: string;
  companyName: string;
  status: string;
  openDate: string | null;
  closeDate: string | null;
  segment: string | null;
  listingExchanges: readonly string[] | null;
  designatedExchange: string | null;
}

/** What each exchange's list said for one target; a list that could not be read is in `unread`. */
export interface LiveExchangeReading {
  rows: Partial<Record<OpeningDaySource, OpeningDayPayload>>;
  unread: ReadonlySet<OpeningDaySource>;
}

const isExchange = (v: unknown): v is OpeningDaySource => v === 'NSE' || v === 'BSE';

/**
 * Who may release an admin-held date (OD-141): the field manifest's rank, NSE first for a mainboard
 * issue even when BSE is designated; an SME issue has its one exchange.
 */
export function releaseOrder(t: Pick<LiveIpoTarget, 'segment' | 'listingExchanges' | 'designatedExchange'>): OpeningDaySource[] {
  return exchangeOrder({ ...t, designatedExchange: null });
}

/**
 * The exchanges that can speak for this IPO, its own first (D27: the designated exchange, else the only
 * one it lists on, else NSE for a mainboard issue).
 */
export function exchangeOrder(t: Pick<LiveIpoTarget, 'segment' | 'listingExchanges' | 'designatedExchange'>): OpeningDaySource[] {
  const listed = (t.listingExchanges ?? []).filter(isExchange);
  const designated = t.segment === 'MAINBOARD' && isExchange(t.designatedExchange) ? t.designatedExchange : null;
  const own: OpeningDaySource = designated ?? (listed.length === 1 ? listed[0] : 'NSE');
  const all: OpeningDaySource[] = [own, own === 'NSE' ? 'BSE' : 'NSE'];
  return listed.length === 0 ? all : all.filter((e) => listed.includes(e));
}

export { isMatchedByCode } from './live-dates-name-proof.js';

export interface LiveDatesDeps {
  loadTargets: (todayIso: string) => Promise<LiveIpoTarget[]>;
  fetchNseList: () => Promise<ScrapedIPO[]>;
  fetchBseList: () => Promise<BSEListRow[]>;
  /** The stored id a list row binds to, or null (no row, held for review, hidden). Throws on a real error. */
  resolveId: (payload: OpeningDayPayload) => Promise<string | null>;
  /** May this list record change the row's dates: an exchange code, or the name with its proofs? */
  matches: (ipoId: string, payload: OpeningDayPayload) => Promise<boolean>;
  /** Price and lot of a record whose list row states none (BSE's board); read only for a changed date. */
  listFacts?: (payload: OpeningDayPayload) => Promise<RecordFacts | null>;
  /** SET openDate/closeDate on exactly this stored row. */
  writeDates: (source: OpeningDaySource, payload: OpeningDayPayload, ipoId: string, ownExchange: boolean) => Promise<OpeningDayWriteOutcome>;
  /** Requirement 1.5: the status follows the own exchange's dates in the same wake. */
  followStatus: (ipoId: string, source: OpeningDaySource, payload: OpeningDayPayload, datesChanged: boolean, now: Date) => Promise<{ from: string; to: string } | null>;
  /** OD-106: judge an admin-held date; answers are in the field's rank order (OD-141). No hold, nothing happens. */
  releaseHeld: (ipoId: string, field: LiveDateField, answers: HeldFieldAnswers) => Promise<{ holdReleased: boolean }>;
  /** Requirement 1.9 plugs in here. */
  onTarget?: (target: LiveIpoTarget, reading: LiveExchangeReading) => Promise<void>;
}

export interface LiveDatesSummary {
  targets: number;
  written: Array<{ companyName: string; source: OpeningDaySource; from: string; to: string }>;
  adminReplaced: Array<{ companyName: string; field: LiveDateField }>;
  statusFollowed: Array<{ companyName: string; from: string; to: string }>;
  /** A changed date from a record matched by name without its proofs: nothing written. */
  heldNameOnly: string[];
  /** Open IPOs on neither list: nothing changes, one report line. */
  onNoList: string[];
  failures: string[];
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function runLiveDates(deps: LiveDatesDeps, now: Date = new Date(), budgetMs = LIVE_DATES_BUDGET_MS): Promise<LiveDatesSummary> {
  const summary: LiveDatesSummary = { targets: 0, written: [], adminReplaced: [], statusFollowed: [], heldNameOnly: [], onNoList: [], failures: [] };
  const targets = await deps.loadTargets(istDayIso(now));
  summary.targets = targets.length;
  if (targets.length === 0) return summary;

  const started = Date.now();
  const bounded = async <T>(label: string, p: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}: no answer within ${budgetMs / 2} ms`)), budgetMs / 2);
    });
    try {
      return await Promise.race([p, late]);
    } finally {
      clearTimeout(timer);
    }
  };
  const [nse, bse] = await Promise.allSettled([bounded('NSE list', deps.fetchNseList()), bounded('BSE list', deps.fetchBseList())]);
  const unread = new Set<OpeningDaySource>();
  if (nse.status === 'rejected') { unread.add('NSE'); summary.failures.push(`NSE list: ${message(nse.reason)}`); }
  if (bse.status === 'rejected') { unread.add('BSE'); summary.failures.push(`BSE list: ${message(bse.reason)}`); }

  const todayIso = istDayIso(now);
  const payloads: Array<[OpeningDaySource, OpeningDayPayload]> = [];
  for (const row of nse.status === 'fulfilled' ? nse.value : []) {
    const p = listRowPayload('NSE', row, todayIso);
    if (p) payloads.push(['NSE', p]);
  }
  for (const row of bse.status === 'fulfilled' ? bse.value : []) {
    const p = listRowPayload('BSE', row, todayIso);
    if (p) payloads.push(['BSE', p]);
  }

  const wanted = new Set(targets.map((t) => t.id));
  const readings = new Map<string, LiveExchangeReading['rows']>();
  for (const [source, payload] of payloads) {
    if (Date.now() - started > budgetMs) break;
    try {
      const id = await deps.resolveId(payload);
      if (id && wanted.has(id)) readings.set(id, { ...readings.get(id), [source]: payload });
    } catch (error) {
      summary.failures.push(`${source} ${payload.companyName}: ${message(error)}`);
    }
  }

  for (const t of targets) {
    if (Date.now() - started > budgetMs) {
      summary.failures.push(`live dates: budget of ${budgetMs} ms used up, ${t.companyName} and later IPOs wait for the next wake`);
      break;
    }
    const rows = readings.get(t.id) ?? {};
    if (!rows.NSE && !rows.BSE && unread.size === 0) summary.onNoList.push(t.companyName);
    // OD-389: a refused one-day window is judged here, before the override or the writer can weigh it,
    // and counts as an unread list (OD-145: unknown never hands the decision down).
    const usable: LiveExchangeReading['rows'] = { ...rows };
    const unknown = new Set(unread);
    for (const s of ['NSE', 'BSE'] as const) {
      const p = rows[s];
      const held = { ...t, offeringType: 'IPO' };
      if (!p || !refusesOneDayWindow(s, p, held)) continue;
      reportRefusedWindow(s, p, held);
      delete usable[s];
      unknown.add(s);
    }
    const order = exchangeOrder(t);
    try {
      for (const s of ['NSE', 'BSE'] as const) {
        const p = usable[s];
        if (!p || !LIVE_DATE_FIELDS.some((f) => p[f] !== t[f])) continue;
        const listFacts = p.listFacts ?? (await deps.listFacts?.(p)) ?? null;
        if (await deps.matches(t.id, { ...p, listFacts })) continue;
        summary.heldNameOnly.push(`${t.companyName} (${s}): ${p.openDate} to ${p.closeDate}`);
        delete usable[s];
        unknown.add(s);
      }
      for (const field of LIVE_DATE_FIELDS) {
        // A silent or unread higher exchange is UNKNOWN, so it never hands the decision down (OD-145).
        const answers = releaseOrder(t).map((source) =>
          usable[source]
            ? { source, value: usable[source]![field], outcome: 'SUPPLIED' }
            : { source, value: null, outcome: 'NOT_AVAILABLE_YET' }
        );
        if ((await deps.releaseHeld(t.id, field, answers as HeldFieldAnswers)).holdReleased) {
          summary.adminReplaced.push({ companyName: t.companyName, field });
        }
      }

      // Own exchange first. An unread one may disagree with the other, so that IPO waits a wake.
      const source = order.find((s) => usable[s] || unknown.has(s));
      const payload = source ? usable[source] : undefined;
      if (source && payload) {
        const changed = LIVE_DATE_FIELDS.some((f) => payload[f] !== t[f]);
        const own = source === order[0];
        const wrote = changed && (await deps.writeDates(source, payload, t.id, own)) === 'updated';
        if (wrote) {
          summary.written.push({
            companyName: t.companyName,
            source,
            from: `${t.openDate} to ${t.closeDate}`,
            to: `${payload.openDate} to ${payload.closeDate}`,
          });
        }
        if (own) {
          const datesChanged = wrote || summary.adminReplaced.some((a) => a.companyName === t.companyName);
          const followed = await deps.followStatus(t.id, source, payload, datesChanged, now);
          if (followed) summary.statusFollowed.push({ companyName: t.companyName, ...followed });
        }
      }
      await deps.onTarget?.(t, { rows, unread });
    } catch (error) {
      summary.failures.push(`${t.companyName}: ${message(error)}`);
    }
  }

  logger.info(summary, 'live dates: run complete');
  return summary;
}
