/**
 * Records the first change of share basis after listing of each recently listed IPO (row E-price-bonus-split). BSE is one
 * call covering every IPO, and its list is the current one. NSE is one file a day, each listing the actions still to
 * come: a stored cursor walks from the oldest listing forward, and the last REREAD_DAYS are read again every run.
 */
import { mergeShareActionNotes } from '@ipodhan/shared/utils/share-action';
import type { ActionRead, ShareAction } from './share-action-source.js';
import { HISTORY_WINDOW_DAYS } from './daily-close-step.js';

export const REREAD_DAYS = 10;
export const NSE_FILES_PER_RUN = 40;
/** Actions are announced ahead of their ex-date; readers hold the figures only once that date comes. */
export const AHEAD_DAYS = 30;
/** A day file that has failed on this many different days is passed: it would stop the walk for good. */
export const MAX_DAY_FAILURES = 3;
/** Longer than any run of days without trading, so no NSE file in this many days means the reading broke. */
export const NSE_SILENT_DAYS = 7;

export interface ShareActionCandidate {
  id: string;
  slug: string;
  listingDate: string;
  symbol: string | null;
  bseScripCode: string | null;
  listingExchanges: readonly string[] | null;
  storedExDate: string | null;
  storedNote: string | null;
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
  /** Null clears a stored action the exchanges have withdrawn. False: an admin holds it, nothing written. */
  save: (candidate: ShareActionCandidate, action: Pick<ShareAction, 'exDate' | 'note'> | null) => Promise<boolean | void>;
  /** Records that a day's file failed today; returns on how many different days it has. */
  noteFailedDay: (isoDay: string, today: string) => Promise<number>;
}

export interface ShareActionSummary {
  candidates: number;
  recorded: string[];
  cleared: string[];
  /** Day files passed unread after failing on MAX_DAY_FAILURES days. */
  skippedDays: string[];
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

/**
 * The earliest change after listing, naming every change of that day. An SME symbol of a BSE-only company may belong to
 * another company on NSE.
 */
export function firstActionSinceListing(c: ShareActionCandidate, actions: ShareAction[]): ShareAction | null {
  const own = actions.filter((a) =>
    a.exDate > c.listingDate &&
    (a.exchange === 'BSE' ? a.code === (c.bseScripCode ?? '').trim() : listsOnNse(c) && a.code === upper(c.symbol)));
  const first = own.sort((x, y) => x.exDate.localeCompare(y.exDate))[0];
  if (!first) return null;
  return { ...first, note: mergeShareActionNotes(own.filter((a) => a.exDate === first.exDate).map((a) => a.note)) };
}

interface DayFile {
  day: string;
  actions: ShareAction[];
}

/**
 * Every file lists the actions still to come, so one that an earlier file printed and the last file before its ex-date
 * no longer prints was moved or withdrawn.
 */
export function standingNseActions(files: DayFile[]): ShareAction[] {
  const key = (a: ShareAction) => `${a.code}|${a.exDate}`;
  const listed = files.map((f) => new Set(f.actions.map(key)));
  return files.flatMap((f) => f.actions).filter((a) => {
    const first = listed.findIndex((keys) => keys.has(key(a)));
    let last = files.length - 1;
    while (last >= 0 && files[last].day >= a.exDate) last--;
    return last <= first || listed[last].has(key(a));
  });
}

interface NseRead {
  actions: ShareAction[];
  /** The walk reached today and holds a recent file, so it speaks for what is still to come. */
  current: boolean;
}

async function readNse(from: string, today: string, deps: ShareActionDeps, summary: ShareActionSummary): Promise<NseRead> {
  const cursor = await deps.readCursor();
  const reread = shift(today, -REREAD_DAYS);
  const next = cursor ? shift(cursor, 1) : from;
  const start = next < reread ? next : reread;
  const read: DayFile[] = [];
  let through: string | null = null;
  let files = 0;
  for (let day = start; day <= today && files < NSE_FILES_PER_RUN; day = shift(day, 1), files++) {
    const file = await deps.nse(day);
    if (file.state === 'failed') {
      if ((await deps.noteFailedDay(day, today)) < MAX_DAY_FAILURES) {
        summary.errors.push(file.reason);
        break;
      }
      summary.skippedDays.push(file.reason);
    }
    if (file.state === 'ok') read.push({ day, actions: file.actions });
    through = day;
  }
  summary.nseReadThrough = through;
  const recent = !!read.length && read[read.length - 1].day >= shift(today, -NSE_SILENT_DAYS);
  if (through === today && !recent) {
    summary.errors.push(`no NSE action file from nsearchives.nseindia.com in the last ${NSE_SILENT_DAYS} days`);
  }
  return { actions: standingNseActions(read), current: through === today && recent };
}

/** What to store for one IPO; undefined leaves the stored action as it is. */
function changeFor(
  c: ShareActionCandidate,
  found: ShareAction | null,
  today: string,
  allRead: boolean
): ShareAction | null | undefined {
  // A date still to come follows what the exchanges say now; a past one only gives way to an earlier one.
  const toCome = !!c.storedExDate && c.storedExDate > today && allRead;
  if (!found) return toCome ? null : undefined;
  if (!c.storedExDate || found.exDate < c.storedExDate) return found;
  if (found.exDate !== c.storedExDate) return toCome ? found : undefined;
  const note = toCome ? found.note : mergeShareActionNotes([c.storedNote, found.note]);
  return note === c.storedNote ? undefined : { ...found, note };
}

export async function runShareActions(candidates: ShareActionCandidate[], today: string, deps: ShareActionDeps): Promise<ShareActionSummary> {
  const summary: ShareActionSummary = {
    candidates: candidates.length, recorded: [], cleared: [], skippedDays: [], nseReadThrough: null, errors: [],
  };
  if (candidates.length === 0) return summary;
  const oldest = (list: ShareActionCandidate[]) => list.map((c) => c.listingDate).sort()[0];
  const bse = await deps.bse(oldest(candidates), shift(today, AHEAD_DAYS));
  if (bse.state === 'failed') summary.errors.push(bse.reason);
  const actions = bse.state === 'ok' ? [...bse.actions] : [];
  const onNse = candidates.filter(listsOnNse);
  let nseCurrent = false;
  if (onNse.length > 0) {
    const nse = await readNse(oldest(onNse), today, deps, summary);
    actions.push(...nse.actions);
    nseCurrent = nse.current;
  }

  let unsaved = false;
  for (const c of candidates) {
    const onBse = !!(c.bseScripCode ?? '').trim();
    const allRead = (onBse || listsOnNse(c)) && (!onBse || bse.state === 'ok') && (!listsOnNse(c) || nseCurrent);
    const change = changeFor(c, firstActionSinceListing(c, actions), today, allRead);
    if (change === undefined) continue;
    try {
      if ((await deps.save(c, change)) === false) continue;
      if (change) summary.recorded.push(`${c.slug}: ${change.note}, ex ${change.exDate} (${change.exchange})`);
      else summary.cleared.push(c.slug);
    } catch (error) {
      unsaved = true;
      summary.errors.push(`${c.slug}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // Moved only when every write landed, so a failed one is read again.
  if (summary.nseReadThrough && !unsaved) await deps.writeCursor(summary.nseReadThrough);
  return summary;
}
