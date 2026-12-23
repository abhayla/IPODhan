/**
 * REIT, SM REIT and InvIT units from BSE's daily equity file.
 *
 * BSE's active-equity scrip master (bse-scrip-master.ts) carries no trust units, so their scrip code and ISIN come from
 * the exchange's daily equity file, series IF. The file lists only what traded that day (PropShare Celestia traded on
 * 18 Dec 2026 and not on 21 Dec), so days are read newest first until every wanted ISIN has been seen.
 */
import type { BseScripRow } from './bse-scrip-master.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const TRUST_SERIES = 'IF';
const DEFAULT_DAYS = 30;
/** An outage ends the walk: it must not hold a wake for 30 timeouts. */
const MAX_FAILURES_IN_A_ROW = 3;

export interface BseTrustUnits {
  units: BseScripRow[];
  /** Why a wanted unit may be missing because a read failed; null when every read answered. */
  problem: string | null;
}

export const bseBhavcopyUrl = (isoDay: string): string =>
  `https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_${isoDay.replace(/-/g, '')}_F_0000.CSV`;

/** Where the four columns sit in the header line, or null for anything that is not the daily file. */
function columnsOf(header: string): number[] | null {
  const columns = header.split(',').map((c) => c.trim());
  const at = ['FinInstrmId', 'ISIN', 'SctySrs', 'FinInstrmNm'].map((c) => columns.indexOf(c));
  return at.includes(-1) ? null : at;
}

/** The trust-unit lines of one daily file; [] for anything that is not that file. */
export function parseBseTrustUnits(body: string, sourceUrl: string): BseScripRow[] {
  const [header = '', ...lines] = body.split(/\r?\n/);
  const at = columnsOf(header);
  if (!at) return [];
  const out: BseScripRow[] = [];
  for (const line of lines) {
    const cells = line.split(',');
    const [scripCode, isin, series, name] = at.map((i) => (cells[i] ?? '').trim());
    if (series !== TRUST_SERIES || !/^\d{6}$/.test(scripCode) || !/^IN[A-Z0-9]{10}$/.test(isin) || !name) continue;
    out.push({ scripCode, isin, name, group: TRUST_SERIES, status: 'Active', sourceUrl });
  }
  return out;
}

export async function fetchBseTrustUnits(
  today: string,
  wantedIsins: ReadonlySet<string>,
  opts: { fetch?: (url: string, init?: RequestInit) => Promise<Response>; days?: number } = {}
): Promise<BseTrustUnits> {
  const get = opts.fetch ?? fetch;
  const byIsin = new Map<string, BseScripRow>();
  const waiting = new Set([...wantedIsins].map((i) => i.toUpperCase()));
  let filesRead = 0;
  let failures = 0;
  let inARow = 0;
  let lastError = 'no daily file in the window';
  const failed = (why: string) => { failures++; inARow++; lastError = why; };
  const day = new Date(`${today}T00:00:00Z`);
  for (let i = 0; i < (opts.days ?? DEFAULT_DAYS) && waiting.size > 0 && inARow < MAX_FAILURES_IN_A_ROW; i++, day.setUTCDate(day.getUTCDate() - 1)) {
    const url = bseBhavcopyUrl(day.toISOString().slice(0, 10));
    try {
      const res = await get(url, { headers: { 'User-Agent': UA, Referer: 'https://www.bseindia.com/' }, signal: AbortSignal.timeout(20_000) });
      // A weekend, a holiday or a day not yet published has no file: BSE answers 200 with its home page (or 404).
      const noFile = () => { inARow = 0; lastError = `no daily file at ${url}`; };
      if (res.status === 404) { noFile(); continue; }
      if (!res.ok) { failed(`HTTP ${res.status} from ${url}`); continue; }
      const body = await res.text();
      if (!columnsOf(body.split(/\r?\n/, 1)[0])) { noFile(); continue; }
      const units = parseBseTrustUnits(body, url);
      if (units.length === 0) { failed(`no trust unit line in ${url}`); continue; }
      filesRead++;
      inARow = 0;
      for (const u of units) {
        if (!byIsin.has(u.isin)) byIsin.set(u.isin, u);
        waiting.delete(u.isin);
      }
    } catch (error) {
      const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
      failed(`${error instanceof Error ? error.message : String(error)}${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : ''}`);
    }
  }
  if (filesRead === 0 && wantedIsins.size > 0) throw new Error(`BSE trust units: no daily equity file could be read; last: ${lastError}`);
  const problem = failures > 0 && waiting.size > 0 ? `BSE trust units: ${failures} daily file read(s) failed; last: ${lastError}` : null;
  return { units: [...byIsin.values()], problem };
}
