/**
 * Matching an IPO to the NSE and BSE security masters (OD-234). Shared by the read-only reading
 * scraper/scripts/read-listing-existence.ts and the daily witness job (scheduler/jobs/listing-existence-job.ts), so the
 * reading and the live path can never disagree. Pure over already-fetched masters; no I/O.
 */
import type { NseMasterRow } from '../scrapers/nse-equity-master.js';
import type { BseScripRow } from '../scrapers/bse-scrip-master.js';
import { normalizeCompanyName } from '../scrapers/exchange-segment-oracle.js';
import type { ExchangeHit } from './listing-existence-verdict.js';

/** A board under this many rows counts as unavailable (a half-loaded list must never say "not found"). */
export const MIN_NSE_ROWS_PER_BOARD = 50;
/** The BSE scrip master holds thousands of active equity scrips; a list under this is truncated and counts as unavailable. */
export const MIN_BSE_ROWS = 1000;

export interface ExistenceCandidate {
  slug: string; company_name: string; symbol: string | null; isin: string | null; bse_scrip_code: string | null;
  offering_type: string; segment: string | null; open_date: string | null; close_date: string | null; listing_date: string | null; listing_date_source: string | null;
}

/** The kinds the daily read covers (OD-264). Also the SQL filter of the job and of the read-only reading. */
export const LISTING_CHECK_OFFERING_TYPES_SQL = "('IPO', 'REITS', 'INVITS')";

/** SM REITs are stored as offering_type IPO on some slots, so the trust's own legal name counts too. */
export function isTrustUnits(c: Pick<ExistenceCandidate, 'company_name' | 'offering_type'>): boolean {
  if (c.offering_type === 'REITS' || c.offering_type === 'INVITS') return true;
  const n = c.company_name;
  // A trust unit issuer's name ENDS in "Trust" ("Nexus Select Trust"); a company with the word inside its name does not.
  return /\b(reit|invit|(investment|infrastructure|infra|realty|real estate) trust)\b/i.test(n) || /\btrust$/i.test(n.trim());
}

/** A placeholder ("NA", "-", "0") is not something an exchange list can be searched for. */
function hasUsableIdentifier(c: Pick<ExistenceCandidate, 'symbol' | 'isin' | 'bse_scrip_code'>): boolean {
  const s = String(c.symbol ?? '').trim().toUpperCase();
  return /^IN[A-Z0-9]{10}$/.test(String(c.isin ?? '').trim().toUpperCase())
    || /^\d{6}$/.test(String(c.bse_scrip_code ?? '').trim())
    || (/[A-Z0-9]{2}/.test(s) && !['NA', 'NIL', 'TBA', 'TBD', 'NONE', 'NULL'].includes(s));
}

/** "Sobo Films Holdings" is BSE's "SOBO Films Holding Ltd": the same name with a plural differing. */
const pluralKey = (name: string): string => normalizeCompanyName(name.replace(/([A-Za-z]{3,})s\b/gi, '$1'));

const SME_GROUPS: ReadonlySet<string> = new Set(['M', 'MT']);

/** The one BSE row whose name differs only by a plural and sits on the IPO's own board, else null. */
export function bsePluralHit(c: Pick<ExistenceCandidate, 'company_name' | 'segment'>, rows: BseScripRow[]) {
  const key = pluralKey(c.company_name);
  const hits = rows.filter((r) => pluralKey(r.name) === key && SME_GROUPS.has(r.group) === (c.segment === 'SME'));
  return hits.length === 1 ? { by: 'name' as const, name: hits[0].name, code: hits[0].scripCode, group: hits[0].group } : null;
}

/** The one builder of the verdict's input, shared by the live job and the read-only reading. */
export function existenceInput(c: ExistenceCandidate, nseRows: NseMasterRow[], nseIdx: NseIndex, bseIdx: BseIndex, up: { nseUp: boolean; bseUp: boolean }) {
  const nse = nseHitFor(c, nseRows, nseIdx);
  // An exact name held by several BSE rows is not settled by a plural spelling of one of them.
  const exactAmbiguous = (bseIdx.name.get(normalizeCompanyName(c.company_name))?.length ?? 0) > 1;
  const bse = bseHitFor(c, bseIdx) ?? (exactAmbiguous ? null : bsePluralHit(c, [...bseIdx.name.values()].flat()));
  return {
    ambiguous: isAmbiguous(c, nseIdx, bseIdx), companyName: c.company_name, openDate: c.open_date, closeDate: c.close_date, nse, bse, ...up,
    hasIdentifier: hasUsableIdentifier(c),
    trustUnits: isTrustUnits(c),
  };
}

export const byKey = <T>(rows: T[], keyOf: (r: T) => string): Map<string, T[]> => {
  const m = new Map<string, T[]>();
  for (const r of rows) { const k = keyOf(r); if (k) m.set(k, [...(m.get(k) ?? []), r]); }
  return m;
};
const onlyOne = <T>(arr: T[] | undefined): T | null => (arr && arr.length === 1 ? arr[0] : null);

export function nseHitFor(c: ExistenceCandidate, rows: NseMasterRow[], idx: { sym: Map<string, NseMasterRow[]>; isin: Map<string, NseMasterRow[]>; name: Map<string, NseMasterRow[]> }): (ExchangeHit & { symbol: string; board: string }) | null {
  const mk = (r: NseMasterRow, by: ExchangeHit['by']) => ({ by, name: r.name, listingIso: r.listingIso, symbol: r.symbol, board: r.board });
  const s = c.symbol ? onlyOne(idx.sym.get(c.symbol.toUpperCase())) : null;
  if (s) return mk(s, 'symbol');
  const i = c.isin ? onlyOne(idx.isin.get(c.isin.toUpperCase())) : null;
  if (i) return mk(i, 'isin');
  const n = onlyOne(idx.name.get(normalizeCompanyName(c.company_name)));
  return n ? mk(n, 'name') : null;
}

export function bseHitFor(c: ExistenceCandidate, idx: { isin: Map<string, BseScripRow[]>; code: Map<string, BseScripRow[]>; name: Map<string, BseScripRow[]> }): (ExchangeHit & { code: string; group: string }) | null {
  const mk = (r: BseScripRow, by: ExchangeHit['by']) => ({ by, name: r.name, code: r.scripCode, group: r.group });
  const i = c.isin ? onlyOne(idx.isin.get(c.isin.toUpperCase())) : null;
  if (i) return mk(i, 'isin');
  const k = c.bse_scrip_code ? onlyOne(idx.code.get(String(c.bse_scrip_code))) : null;
  if (k) return mk(k, 'scripcode');
  const n = onlyOne(idx.name.get(normalizeCompanyName(c.company_name)));
  return n ? mk(n, 'name') : null;
}


export type NseIndex = { sym: Map<string, NseMasterRow[]>; isin: Map<string, NseMasterRow[]>; name: Map<string, NseMasterRow[]> };
export type BseIndex = { isin: Map<string, BseScripRow[]>; code: Map<string, BseScripRow[]>; name: Map<string, BseScripRow[]> };

export function buildNseIndex(rows: NseMasterRow[]): NseIndex {
  return { sym: byKey(rows, (r) => r.symbol), isin: byKey(rows, (r) => r.isin), name: byKey(rows, (r) => normalizeCompanyName(r.name)) };
}

export function buildBseIndex(rows: BseScripRow[]): BseIndex {
  return { isin: byKey(rows, (r) => r.isin), code: byKey(rows, (r) => r.scripCode), name: byKey(rows, (r) => normalizeCompanyName(r.name)) };
}

export function bseListIsUp(rows: BseScripRow[]): boolean {
  return rows.length >= MIN_BSE_ROWS;
}

export function nseListIsUp(rows: NseMasterRow[]): boolean {
  return rows.filter((r) => r.board === 'MAIN').length >= MIN_NSE_ROWS_PER_BOARD && rows.filter((r) => r.board === 'SME').length >= MIN_NSE_ROWS_PER_BOARD;
}

/** True when any lookup key of the candidate matched more than one exchange row (the company may be listed, never say not found). */
export function isAmbiguous(c: ExistenceCandidate, nseIdx: NseIndex, bseIdx: BseIndex): boolean {
  return [c.symbol && nseIdx.sym.get(c.symbol.toUpperCase()), c.isin && nseIdx.isin.get(c.isin.toUpperCase()), nseIdx.name.get(normalizeCompanyName(c.company_name)),
    c.isin && bseIdx.isin.get(c.isin.toUpperCase()), c.bse_scrip_code && bseIdx.code.get(String(c.bse_scrip_code)), bseIdx.name.get(normalizeCompanyName(c.company_name))]
    .some((rows) => Array.isArray(rows) && rows.length > 1);
}
