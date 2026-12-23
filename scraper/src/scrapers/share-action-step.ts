/**
 * Records the first bonus issue or split after listing of each recently listed IPO (row E-price-bonus-split). BSE is one
 * call covering every IPO. NSE is one file a day: a stored cursor walks from the oldest listing forward, and the last
 * REREAD_DAYS are read again every run for actions announced late.
 */
import type { ActionRead, ShareAction } from './share-action-source.js';
import { HISTORY_WINDOW_DAYS } from './daily-close-step.js';

export const REREAD_DAYS = 10;
export const NSE_FILES_PER_RUN = 40;
/** Actions are announced ahead of their ex-date; readers hold the figures only once that date comes. */
export const AHEAD_DAYS = 30;

export interface ShareActionCandidate {
  id: string;
  slug: string;
  listingDate: string;
  symbol: string | null;
  bseScripCode: string | null;
  listingExchanges: readonly string[] | null;
  storedExDate: string | null;
  issuePrice: number | null;
  /** Daily prices are stored for it, so its page block stays up however old the listing is. */
  hasDailyCloses: boolean;
}

export interface ShareActionDeps {
  bse: (fromDay: string, toDay: string) => Promise<ActionRead>;
  nse: (isoDay: string) => Promise<ActionRead>;
  /** Last day whose NSE file was read; null when unknown. */
  readCursor: () => Promise<string | null>;
  writeCursor: (isoDay: string) => Promise<void>;
  save: (candidate: ShareActionCandidate, action: ShareAction) => Promise<void>;
}

export interface ShareActionSummary {
  candidates: number;
  recorded: string[];
  nseReadThrough: string | null;
  errors: string[];
}

const shift = (iso: string, days: number): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const upper = (v: string | null): string => (v ?? '').trim().toUpperCase();
const listsOnNse = (c: ShareActionCandidate): boolean => !!c.listingExchanges?.some((e) => e.toUpperCase() === 'NSE');

/** Every listing whose prices are still compared: recent ones, and any older one whose daily history is kept. */
export function needsShareActions(c: Pick<ShareActionCandidate, 'listingDate' | 'hasDailyCloses'>, today: string): boolean {
  return c.hasDailyCloses || c.listingDate >= shift(today, -HISTORY_WINDOW_DAYS);
}

/** The earliest action after listing. An SME symbol of a BSE-only company may belong to another company on NSE. */
export function firstActionSinceListing(c: ShareActionCandidate, actions: ShareAction[]): ShareAction | null {
  const own = actions.filter((a) =>
    a.exDate > c.listingDate &&
    (a.exchange === 'BSE' ? a.code === (c.bseScripCode ?? '').trim() : listsOnNse(c) && a.code === upper(c.symbol)));
  return own.sort((x, y) => x.exDate.localeCompare(y.exDate))[0] ?? null;
}

async function readNse(from: string, today: string, deps: ShareActionDeps, summary: ShareActionSummary): Promise<ShareAction[]> {
  const cursor = await deps.readCursor();
  const reread = shift(today, -REREAD_DAYS);
  const next = cursor ? shift(cursor, 1) : from;
  const start = next < reread ? next : reread;
  const actions: ShareAction[] = [];
  let through: string | null = null;
  let files = 0;
  for (let day = start; day <= today && files < NSE_FILES_PER_RUN; day = shift(day, 1), files++) {
    const read = await deps.nse(day);
    if (read.state === 'failed') {
      summary.errors.push(read.reason);
      break;
    }
    if (read.state === 'ok') actions.push(...read.actions);
    through = day;
  }
  summary.nseReadThrough = through;
  return actions;
}

export async function runShareActions(candidates: ShareActionCandidate[], today: string, deps: ShareActionDeps): Promise<ShareActionSummary> {
  const summary: ShareActionSummary = { candidates: candidates.length, recorded: [], nseReadThrough: null, errors: [] };
  if (candidates.length === 0) return summary;
  const oldest = (list: ShareActionCandidate[]) => list.map((c) => c.listingDate).sort()[0];
  const bse = await deps.bse(oldest(candidates), shift(today, AHEAD_DAYS));
  if (bse.state === 'failed') summary.errors.push(bse.reason);
  const actions = bse.state === 'ok' ? [...bse.actions] : [];
  const onNse = candidates.filter(listsOnNse);
  if (onNse.length > 0) actions.push(...(await readNse(oldest(onNse), today, deps, summary)));

  let unsaved = false;
  for (const c of candidates) {
    const found = firstActionSinceListing(c, actions);
    // A stored date still to come follows the exchange if it moves; a past one only gives way to an earlier one.
    const news = found && (!c.storedExDate || found.exDate < c.storedExDate || (c.storedExDate > today && found.exDate !== c.storedExDate));
    if (!news) continue;
    try {
      await deps.save(c, found);
      summary.recorded.push(`${c.slug}: ${found.note}, ex ${found.exDate} (${found.exchange})`);
    } catch (error) {
      unsaved = true;
      summary.errors.push(`${c.slug}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // Moved only when every write landed, so a failed one is read again.
  if (summary.nseReadThrough && !unsaved) await deps.writeCursor(summary.nseReadThrough);
  return summary;
}
