/**
 * The exchanges' corporate action data, free and without a key (checked 23 Dec 2026). BSE: one call gives every
 * company's actions between two ex-dates, keyed on the scrip code; its CDN serves Node fetch and refuses curl.
 * NSE: its API refuses servers, but each day's PR zip on the archive host holds `bc<date>.csv`, the actions with
 * their ex-dates for the coming days, keyed on the symbol.
 */
import { describeShareAction } from '@ipodhan/shared/utils/share-action';
import { unzipMember } from './exchange-daily-file.js';
import { guardedFetch } from './nse-host-guard.js';
import type { Exchange } from '../services/listing-day-price.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

export interface ShareAction {
  exchange: Exchange;
  /** BSE: the scrip code. NSE: the symbol. */
  code: string;
  exDate: string;
  note: string;
}

export type ActionRead =
  | { state: 'ok'; actions: ShareAction[] }
  | { state: 'absent' }
  | { state: 'failed'; reason: string };

type Get = (url: string, init?: RequestInit) => Promise<Response>;

export const bseActionsUrl = (fromDay: string, toDay: string): string =>
  'https://api.bseindia.com/BseIndiaAPI/api/DefaultData/w?' +
  `Fdate=${fromDay.replace(/-/g, '')}&Purposecode=&TDate=${toDay.replace(/-/g, '')}` +
  '&ddlcategorys=E&ddlindustrys=&scripcode=&segment=0&strSearch=S';

export const nsePrUrl = (isoDay: string): string =>
  `https://nsearchives.nseindia.com/archives/equities/bhavcopy/pr/PR${isoDay.slice(8)}${isoDay.slice(5, 7)}${isoDay.slice(2, 4)}.zip`;

/** Null for anything that is not the list. The range asked for always holds rows, so an empty one is a bad answer. */
export function parseBseActions(body: unknown): ShareAction[] | null {
  if (!Array.isArray(body) || body.length === 0) return null;
  const actions: ShareAction[] = [];
  for (const row of body as Array<Record<string, unknown>>) {
    const note = describeShareAction(String(row.Purpose ?? ''));
    const day = /^(\d{4})(\d{2})(\d{2})$/.exec(String(row.exdate ?? ''));
    if (note && day) actions.push({ exchange: 'BSE', code: String(row.scrip_code), exDate: `${day[1]}-${day[2]}-${day[3]}`, note });
  }
  return actions;
}

/** SERIES,SYMBOL,SECURITY,RECORD_DT,BC_STRT_DT,BC_END_DT,EX_DT,ND_STRT_DT,ND_END_DT,PURPOSE */
export function parseNseActions(csv: string): ShareAction[] | null {
  const [header = '', ...lines] = csv.split(/\r?\n/);
  const names = header.split(',').map((c) => c.trim());
  const [symbol, exDate, purpose] = ['SYMBOL', 'EX_DT', 'PURPOSE'].map((c) => names.indexOf(c));
  // A header with no rows would read as every action withdrawn.
  if (symbol < 0 || exDate < 0 || purpose < 0 || !lines.some((l) => l.trim())) return null;
  const actions: ShareAction[] = [];
  for (const line of lines) {
    const cells = line.split(',');
    const note = describeShareAction(cells.slice(purpose).join(','));
    const day = (cells[exDate] ?? '').trim();
    if (note && /^\d{4}-\d{2}-\d{2}$/.test(day)) actions.push({ exchange: 'NSE', code: cells[symbol].trim().toUpperCase(), exDate: day, note });
  }
  return actions;
}

const why = (error: unknown): string => {
  const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
  return `${error instanceof Error ? error.message : String(error)}${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : ''}`;
};

export async function fetchBseActions(fromDay: string, toDay: string, get: Get = fetch): Promise<ActionRead> {
  const url = bseActionsUrl(fromDay, toDay);
  try {
    const res = await get(url, {
      headers: { 'User-Agent': UA, Origin: 'https://www.bseindia.com', Referer: 'https://www.bseindia.com/', Accept: 'application/json' },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return { state: 'failed', reason: `HTTP ${res.status} from ${url}` };
    const actions = parseBseActions(await res.json());
    return actions ? { state: 'ok', actions } : { state: 'failed', reason: `no action list from ${url}` };
  } catch (error) {
    return { state: 'failed', reason: `${why(error)} from ${url}` };
  }
}

export async function fetchNseActions(isoDay: string, get: Get = guardedFetch): Promise<ActionRead> {
  const url = nsePrUrl(isoDay);
  try {
    const res = await get(url, { headers: { 'User-Agent': UA, Referer: 'https://www.nseindia.com/' }, signal: AbortSignal.timeout(60_000) });
    if (res.status === 404) return { state: 'absent' };
    if (!res.ok) return { state: 'failed', reason: `HTTP ${res.status} from ${url}` };
    const csv = unzipMember(Buffer.from(await res.arrayBuffer()), (name) => /(^|\/)bc\d+\.csv$/i.test(name));
    const actions = parseNseActions(csv);
    return actions ? { state: 'ok', actions } : { state: 'failed', reason: `unknown columns in ${url}` };
  } catch (error) {
    return { state: 'failed', reason: `${why(error)} from ${url}` };
  }
}
