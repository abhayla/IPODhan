/**
 * OD-393: the exchange code or ISIN of a just-listed IPO that has neither, proven by the exchange's own list on two
 * facts together: the company's name and the listing date. A name alone still joins nothing (OD-69). Older listings
 * are left as they are (D113). A name BSE shortened never proves a code by itself: it takes the price step's proof
 * (cutNameProof) and NSE's row of that security reading as this company; in doubt nothing is stored.
 */
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { nameSimilarity } from '@ipodhan/shared/write-path';
import { scraperWriteBlockedRaw, scraperWriteBlockSqlColumns } from '@ipodhan/shared/services/scraper-write-block';
import type { BseScripMaster } from '../scrapers/bse-scrip-master.js';
import type { NseMasterRow } from '../scrapers/nse-equity-master.js';
import { fetchDailyFile } from '../scrapers/exchange-daily-file.js';
import {
  BSE_NAME_WIDTH, SAME_NAME, cutNameProof, isShortened, listsOn, sharedCutNames, type CutNameProof, type DailyFileRead, type DailyRow, type ListingDayIpo,
} from './listing-day-price.js';
import { writeExchangeKeys, nseListUrl, type KeyFillResult, type KeyRowLite, type KeyScrip } from './identity-daily.js';
import { sqlRows, type IdentityDb } from './identity-db.js';
import { isEquityIsin } from './filing-isin.js';

/** One daily file each; the pool is walked in turn, so a row that never matches cannot take every read. */
export const DEBUT_FILES_PER_RUN = 10;
/** An IPO is tried for this long after it lists, the same window the value fill calls current. */
export const DEBUT_WINDOW_DAYS = 30;

// Never the looser page-link threshold: two companies listing on one day can share most of a name (Capital and Jana
// Small Finance Bank score 0.86).
const sameName = (a: string, b: string): boolean => nameSimilarity(a, b) >= SAME_NAME;

/** NSE's equity lists state each security's listing date. */
export function nseListedScrip(row: { name: string; listingDate: string }, nseRows: readonly NseMasterRow[]): KeyScrip | null {
  const hits = nseRows.filter((r) => r.board !== 'TRUST' && isEquityIsin(r.isin) && r.listingIso === row.listingDate && sameName(row.name, r.name));
  return hits.length === 1 ? { scripCode: '', name: hits[0].name, isin: hits[0].isin, sourceUrl: nseListUrl(hits[0].board), exchange: 'NSE', od: 'OD-393' } : null;
}

/** What the shortened-name proof reads of our own record. */
export type DebutIpo = { name: string; listingDate: string } & Partial<
  Pick<ListingDayIpo, 'symbol' | 'priceBandMin' | 'priceBandMax' | 'listingExchanges' | 'cutNameShared'>
>;

const HELD: Record<Exclude<CutNameProof, 'not-this-name' | 'banded'> | 'nse-only' | 'bse-only' | 'nse-name', string> = {
  'nse-only': 'shortened name, and the IPO does not list on BSE',
  'bse-only': 'shortened name, no whole BSE name reads as this company and it has no NSE listing',
  'nse-name': 'shortened name, the NSE row of this security does not show this company in a whole name',
  'nse-unread': 'shortened name, NSE file not read',
  'no-nse-row': 'shortened name, no row of this security in the NSE file',
  unbanded: 'shortened name, no price band stored to check it against',
  'band-contradicts': 'shortened name, NSE previous close outside our price band',
};

/**
 * NSE's daily file prints at most 25 characters and the parser trims them, so from 24 on the name may be a cut one,
 * which can read as a shorter company of ours: it proves nothing.
 */
const NSE_NAME_WIDTH = 25;
const isNseCut = (name: string): boolean => name.length >= NSE_NAME_WIDTH - 1;

/** Why a shortened name cannot give this IPO a code; null when it can. A wrong code is permanent, so doubt refuses. */
function cutNameDoubt(row: DebutIpo, hit: DailyRow, name: string, files: Record<'NSE' | 'BSE', DailyFileRead>): string | null | 'other' {
  const ipo: ListingDayIpo = {
    companyName: row.name, listingDate: row.listingDate, isin: null, bseScripCode: null, symbol: row.symbol ?? null, issuePrice: null,
    priceBandMin: row.priceBandMin, priceBandMax: row.priceBandMax, listingExchanges: row.listingExchanges ?? null,
    designatedExchange: null, cutNameShared: row.cutNameShared,
  };
  const proof = cutNameProof(ipo, { ...hit, name }, files);
  if (proof === 'not-this-name') return 'other';
  if (!listsOn(ipo, 'BSE')) return HELD['nse-only'];
  // Another company sharing our first 30 letters prints the same shortened name, and a stored code is permanent.
  if (!listsOn(ipo, 'NSE')) return HELD['bse-only'];
  if (proof !== 'banded') return HELD[proof];
  const nseRows = files.NSE.state === 'ok' ? files.NSE.rows : [];
  return nseRows.some((r) => r.isin === hit.isin && !!r.name && !isNseCut(r.name) && sameName(row.name, r.name)) ? null : HELD['nse-name'];
}

// BSE prints a rights entitlement, a preference share or a debenture under the company's own name on its first day.
const firstDayEquities = (day: string, rows: readonly DailyRow[]) =>
  rows.filter((r) => r.exchange === 'BSE' && r.date === day && r.prevClose === 0 && isEquityIsin(r.isin));

// BSE cuts at 30 characters, so a longer name is printed whole with or without "Limited" (the scrip master).
const isCut = (r: DailyRow, name: string): boolean => name.length <= BSE_NAME_WIDTH && isShortened({ ...r, name });

/**
 * The one equity whose first BSE trading day (previous close 0) is this listing date and whose name, as BSE's scrip
 * master or the daily file prints it, is this company. No candidate or more than one writes nothing.
 */
export function bseDebutScrip(
  row: DebutIpo,
  file: { url: string; rows: readonly DailyRow[] },
  master: Pick<BseScripMaster, 'byIsin'>,
  nse: DailyFileRead = { state: 'absent' },
  held: string[] = []
): KeyScrip | null {
  const files: Record<'NSE' | 'BSE', DailyFileRead> = { BSE: { state: 'ok', url: file.url, rows: [...file.rows] }, NSE: nse };
  const names = (r: DailyRow) => [master.byIsin.get(r.isin)?.name, r.name].filter((n): n is string => !!n);
  const doubts = new Set<string>();
  const hits = firstDayEquities(row.listingDate, file.rows).filter((r) => {
    const all = names(r);
    // A name printed whole (usually the scrip master's) outranks a shortened one of the same ISIN.
    const whole = all.filter((n) => !isCut(r, n));
    if (whole.some((n) => sameName(row.name, n))) return true;
    const found = all.filter((n) => isCut(r, n)).map((n) => cutNameDoubt(row, r, n, files)).filter((d) => d !== 'other');
    if (found.length === 0) return false;
    if (whole.length > 0) {
      doubts.add('shortened name, but BSE also prints a whole name that is not this company');
      return false;
    }
    found.forEach((d) => d && doubts.add(d));
    return found.includes(null);
  });
  // A row held above still makes the name ambiguous: dropping it would leave its look-alike as the only candidate.
  const lookAlikes = firstDayEquities(row.listingDate, file.rows).filter((r) => names(r).some((n) => sameName(row.name, n)));
  if (hits.length !== 1 || lookAlikes.length > 1) {
    if (hits.length === 0) held.push(...doubts);
    return null;
  }
  const [hit] = hits;
  return { scripCode: hit.scripCode, name: names(hit)[0], isin: hit.isin, sourceUrl: file.url, od: 'OD-393' };
}

type DebutRow = KeyRowLite & DebutIpo;

/** `unread`: ids of the IPOs whose daily file failed, so only their fill is tried again. `held`: slug and reason. */
export type DebutFillResult = KeyFillResult & { unread: string[]; held: string[] };

export async function runListingDebutKeyFill(
  db: IdentityDb,
  redis: Redis | null,
  lists: { master: BseScripMaster | null; nseRows: readonly NseMasterRow[] },
  today: string,
  fetchFile: typeof fetchDailyFile = fetchDailyFile,
  only?: readonly string[]
): Promise<DebutFillResult> {
  const rows = sqlRows<Record<string, unknown>>(await db.execute(sql`
    SELECT i.id::text AS id, i.slug, i.company_name AS name, i.listing_date::text AS "listingDate", NULLIF(i.symbol, '') AS symbol,
           i.price_range_min::float8 AS "priceBandMin", i.price_range_max::float8 AS "priceBandMax",
           i.listing_exchanges AS "listingExchanges", ${scraperWriteBlockSqlColumns()}
      FROM ipos i
     WHERE i.offering_type = 'IPO' AND i.status = 'LISTED' AND i.hidden_at IS NULL AND i.listing_date IS NOT NULL
       AND COALESCE(i.isin, '') = '' AND COALESCE(i.bse_scrip_code, '') = ''
       AND i.listing_date >= ${today}::date - ${DEBUT_WINDOW_DAYS}::int
     ORDER BY i.listing_date DESC, i.id`))
    .filter((r) => !scraperWriteBlockedRaw(r as never).blocked && (!only || only.includes(String(r.id))))
    .map((r): DebutRow => ({
      id: String(r.id), slug: String(r.slug), name: String(r.name), listingDate: String(r.listingDate).slice(0, 10),
      status: 'LISTED', isin: null, bseScripCode: null, cin: null, bseIpoNo: null, verifierUrl: null,
      symbol: (r.symbol as string | null) ?? null, priceBandMin: r.priceBandMin as number | null, priceBandMax: r.priceBandMax as number | null,
      listingExchanges: (r.listingExchanges as string[] | null) ?? null,
    }));
  // Every company of ours: an upcoming look-alike makes a shortened name ambiguous too.
  const shared = rows.length
    ? sharedCutNames(sqlRows<{ id: string; companyName: string }>(await db.execute(sql`
        SELECT id::text AS id, company_name AS "companyName" FROM ipos WHERE offering_type = 'IPO' AND hidden_at IS NULL`)))
    : new Set<string>();
  const out: DebutFillResult = { candidates: rows.length, filled: [], failed: [], refused: [], unproven: [], unread: [], held: [] };
  // app-clock-ok: read time of the lists for the gate's provenance, never ordered against a database time
  const readAt = new Date();
  const onBse: DebutRow[] = [];
  for (const row of rows) {
    const scrip = nseListedScrip(row, lists.nseRows);
    if (!scrip) {
      onBse.push(row);
      continue;
    }
    await writeExchangeKeys(db, redis, row, scrip, { isin: scrip.isin }, readAt, out);
    // A dual listing takes BSE's code in the same run.
    const bse = lists.master?.byIsin.get(scrip.isin);
    if (bse?.scripCode) {
      const both = { scripCode: bse.scripCode, name: bse.name, isin: scrip.isin, od: 'OD-393' };
      await writeExchangeKeys(db, redis, row, both, { bseScripCode: bse.scripCode }, readAt, out);
    }
  }
  // Without the scrip master a BSE match cannot be named or a dual code proven; NSE listings above are unaffected.
  const { master } = lists;
  if (!master) return out;
  const start = onBse.length ? (Math.floor(Date.parse(today) / 86_400_000) * DEBUT_FILES_PER_RUN) % onBse.length : 0;
  const turn = [...onBse.slice(start), ...onBse.slice(0, start)].slice(0, DEBUT_FILES_PER_RUN);
  let lastReason = '';
  for (const row of turn) {
    const file = await fetchFile('BSE', row.listingDate);
    if (file.state === 'failed') {
      out.unread.push(row.id);
      lastReason = file.reason;
      out.failed.push(`${row.slug}: ${file.reason}`);
      continue;
    }
    if (file.state !== 'ok') {
      out.unproven.push(row.slug);
      continue;
    }
    // NSE's file is the second proof of a shortened name, so it is read only when the day has one.
    const cut = firstDayEquities(row.listingDate, file.rows).some((r) => [master.byIsin.get(r.isin)?.name, r.name].some((n) => !!n && isCut(r, n)));
    const nse: DailyFileRead = cut ? await fetchFile('NSE', row.listingDate) : { state: 'absent' };
    const why: string[] = [];
    const scrip = bseDebutScrip({ ...row, cutNameShared: shared.has(row.id) }, file, master, nse, why);
    if (!scrip) {
      out.held.push(...why.map((reason) => `${row.slug}: ${reason}`));
      if (nse.state === 'failed' && why.includes(HELD['nse-unread'])) {
        out.unread.push(row.id);
        lastReason = nse.reason;
        out.failed.push(`${row.slug}: ${nse.reason}`);
      } else {
        out.unproven.push(row.slug);
      }
      continue;
    }
    await writeExchangeKeys(db, redis, row, scrip, { bseScripCode: scrip.scripCode, isin: scrip.isin }, readAt, out);
  }
  // Reported as a source failure only when no file could be read at all.
  if (turn.length > 0 && out.unread.length === turn.length) out.sourceError = lastReason;
  return out;
}
