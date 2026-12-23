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

export const bseBhavcopyUrl = (isoDay: string): string =>
  `https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_${isoDay.replace(/-/g, '')}_F_0000.CSV`;

/** The trust-unit lines of one daily file; [] for anything that is not that file. */
export function parseBseTrustUnits(body: string, sourceUrl: string): BseScripRow[] {
  const [header = '', ...lines] = body.split(/\r?\n/);
  const columns = header.split(',').map((c) => c.trim());
  const at = ['FinInstrmId', 'ISIN', 'SctySrs', 'FinInstrmNm'].map((c) => columns.indexOf(c));
  if (at.includes(-1)) return [];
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
): Promise<BseScripRow[]> {
  const get = opts.fetch ?? fetch;
  const byIsin = new Map<string, BseScripRow>();
  const waiting = new Set([...wantedIsins].map((i) => i.toUpperCase()));
  let filesRead = 0;
  let lastError = 'no daily file in the window';
  const day = new Date(`${today}T00:00:00Z`);
  for (let i = 0; i < (opts.days ?? DEFAULT_DAYS) && waiting.size > 0; i++, day.setUTCDate(day.getUTCDate() - 1)) {
    const url = bseBhavcopyUrl(day.toISOString().slice(0, 10));
    try {
      const res = await get(url, { headers: { 'User-Agent': UA, Referer: 'https://www.bseindia.com/' }, signal: AbortSignal.timeout(45_000) });
      // A weekend or holiday has no file (HTTP 404).
      if (!res.ok) { lastError = `HTTP ${res.status} from ${url}`; continue; }
      const units = parseBseTrustUnits(await res.text(), url);
      if (units.length > 0) filesRead++;
      for (const u of units) {
        if (!byIsin.has(u.isin)) byIsin.set(u.isin, u);
        waiting.delete(u.isin);
      }
    } catch (error) {
      const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
      lastError = `${error instanceof Error ? error.message : String(error)}${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : ''}`;
    }
  }
  if (filesRead === 0 && wantedIsins.size > 0) throw new Error(`BSE trust units: no daily equity file could be read; last: ${lastError}`);
  return [...byIsin.values()];
}
