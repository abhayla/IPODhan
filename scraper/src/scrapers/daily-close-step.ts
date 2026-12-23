/**
 * Fills the end-of-day history of listed IPOs from the exchanges' daily files (row E-mockup-after-listing): own
 * exchange first, then the other (D63). Each run walks every IPO forward from its last stored day, newest first, and
 * reads at most DAYS_PER_RUN distinct days, so a long history catches up over several runs with no new schedule.
 */
import { exchangeOrder, isSecurity, type DailyFileRead, type DailyRow, type Exchange } from '../services/listing-day-price.js';
import type { DailyClose } from '@ipodhan/shared/utils/price-since-listing';

export const DAYS_PER_RUN = 30;
/** How far back a listing is still taken on; an IPO already started keeps being read. */
export const HISTORY_WINDOW_DAYS = 400;
/** With no trade in this many read days from listing, the identity or listing date is wrong: store nothing. */
const MAX_UNTRADED_START = 10;

export interface DailyCloseCandidate {
  id: string;
  slug: string;
  listingDate: string;
  isin: string | null;
  bseScripCode: string | null;
  listingExchanges: readonly string[] | null;
  designatedExchange: string | null;
  issuePrice: number | null;
  /** Bonus or split since listing, as stored. */
  shareActionExDate: string | null;
  shareActionNote: string | null;
  /** Newest stored day, traded or not. */
  lastDate: string | null;
}

export interface DailyCloseDeps {
  fetchFile: (exchange: Exchange, isoDay: string) => Promise<DailyFileRead>;
  save: (candidate: DailyCloseCandidate, rows: DailyClose[]) => Promise<void>;
}

export interface DailyCloseSummary {
  candidates: number;
  written: number;
  days: number;
  noTradeFound: string[];
  failed: string[];
  fileErrors: string[];
}

const addDay = (iso: string): string => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

function toClose(row: DailyRow): DailyClose {
  return {
    date: row.date, exchange: row.exchange, high: row.high, low: row.low, close: row.close,
    prevClose: row.prevClose, volume: row.volume ?? null,
  };
}

/** An Indian ISIN's first nine characters name the issuer and security type; a split changes only what follows. */
const EQUITY_STEM = 9;

/** The most traded row of this security on the day: the T+0 settlement series shares the ISIN. */
function dayRow(c: DailyCloseCandidate, rows: DailyRow[], day: string): DailyRow | undefined {
  const isin = (c.isin ?? '').trim().toUpperCase();
  const traded = rows.filter((r) => r.date === day && r.series !== 'T0' && r.close > 0);
  let own = traded.filter((r) => isSecurity(r, isin, c.bseScripCode));
  if (own.length === 0 && /^INE.{9}$/.test(isin)) own = traded.filter((r) => r.isin.startsWith(isin.slice(0, EQUITY_STEM)));
  return own.sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0))[0];
}

type DayResult = { kind: 'row'; row: DailyClose } | { kind: 'holiday' } | { kind: 'unknown' };

async function readDay(c: DailyCloseCandidate, day: string, read: (e: Exchange) => Promise<DailyFileRead>): Promise<DayResult> {
  const listsOn = (e: Exchange) => !c.listingExchanges?.length || c.listingExchanges.some((x) => x.toUpperCase() === e);
  const files: DailyFileRead[] = [];
  const order = exchangeOrder(c);
  for (const exchange of order) {
    const file = await read(exchange);
    files.push(file);
    if (file.state === 'ok') {
      const row = dayRow(c, file.rows, day);
      if (row) return { kind: 'row', row: toClose(row) };
    } else if (file.state === 'failed' && listsOn(exchange)) {
      return { kind: 'unknown' };
    }
  }
  if (files.every((f) => f.state !== 'ok')) return { kind: 'holiday' };
  // One exchange traded that day and the other's file is missing: not yet known, never "no trade".
  if (order.some((e, i) => listsOn(e) && files[i].state !== 'ok')) return { kind: 'unknown' };
  return { kind: 'row', row: { date: day, exchange: order[0], high: null, low: null, close: null, prevClose: null, volume: null } };
}

export async function runDailyCloses(candidates: DailyCloseCandidate[], today: string, deps: DailyCloseDeps): Promise<DailyCloseSummary> {
  const summary: DailyCloseSummary = { candidates: candidates.length, written: 0, days: 0, noTradeFound: [], failed: [], fileErrors: [] };
  const files = new Map<string, Promise<DailyFileRead>>();
  const days = new Set<string>();
  const read = (exchange: Exchange, day: string): Promise<DailyFileRead> => {
    const key = `${exchange} ${day}`;
    let file = files.get(key);
    if (!file) {
      file = deps.fetchFile(exchange, day).then((f) => {
        if (f.state === 'failed') summary.fileErrors.push(f.reason);
        return f;
      });
      files.set(key, file);
    }
    return file;
  };
  const newestFirst = [...candidates].sort((a, b) => (b.lastDate ?? b.listingDate).localeCompare(a.lastDate ?? a.listingDate));
  for (const c of newestFirst) {
    try {
      const pending: DailyClose[] = [];
      const claimed: string[] = [];
      let cutOff = false;
      for (let day = c.lastDate ? addDay(c.lastDate) : c.listingDate; day <= today; day = addDay(day)) {
        if (!days.has(day)) {
          if (days.size >= DAYS_PER_RUN) {
            cutOff = true;
            break;
          }
          days.add(day);
          claimed.push(day);
        }
        const result = await readDay(c, day, (e) => read(e, day));
        if (result.kind === 'unknown') break;
        if (result.kind === 'row') pending.push(result.row);
        if (!c.lastDate && pending.length >= MAX_UNTRADED_START && pending.every((r) => r.close === null)) break;
      }
      if (!c.lastDate && pending.every((r) => r.close === null)) {
        // A share never found gives its days back, so it cannot keep older listings from starting.
        for (const day of claimed) days.delete(day);
        if (pending.length > 0 && !cutOff) summary.noTradeFound.push(c.slug);
        continue;
      }
      if (pending.length === 0) continue;
      await deps.save(c, pending);
      summary.written += pending.length;
    } catch (error) {
      const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
      summary.failed.push(`${c.slug}: ${error instanceof Error ? error.message : String(error)}${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : ''}`);
    }
  }
  summary.days = days.size;
  return summary;
}
