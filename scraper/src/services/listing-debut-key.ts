/**
 * OD-393: the exchange code or ISIN of a just-listed IPO that has neither, proven by the exchange's own list on two
 * facts together: the company's name and the listing date. A name alone still joins nothing (OD-69). Older listings
 * are left as they are (D113). A name BSE shortened proves no code by itself: the IPO waits for a whole name.
 */
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { nameSimilarity } from '@ipodhan/shared/write-path';
import { scraperWriteBlockedRaw, scraperWriteBlockSqlColumns } from '@ipodhan/shared/services/scraper-write-block';
import type { BseScripMaster } from '../scrapers/bse-scrip-master.js';
import type { NseMasterRow } from '../scrapers/nse-equity-master.js';
import { fetchDailyFile } from '../scrapers/exchange-daily-file.js';
import { BSE_NAME_WIDTH, SAME_NAME, isShortened, type DailyRow } from './listing-day-price.js';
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

// BSE cuts at 30 characters, so a longer name is printed whole with or without "Limited" (the scrip master).
const isCut = (r: DailyRow, name: string): boolean => name.length <= BSE_NAME_WIDTH && isShortened({ ...r, name });

// BSE prints a rights entitlement, a preference share or a debenture under the company's own name on its first day.
/**
 * The one equity whose first BSE trading day (previous close 0) is this listing date and whose name, as BSE's scrip
 * master or the daily file prints it, is this company. No candidate or more than one writes nothing.
 */
export function bseDebutScrip(
  row: { name: string; listingDate: string },
  file: { url: string; rows: readonly DailyRow[] },
  master: Pick<BseScripMaster, 'byIsin'>
): KeyScrip | null {
  const names = (r: DailyRow) => [master.byIsin.get(r.isin)?.name, r.name].filter((n): n is string => !!n);
  const lookAlikes = file.rows.filter((r) =>
    r.exchange === 'BSE' && r.date === row.listingDate && r.prevClose === 0 && isEquityIsin(r.isin) && names(r).some((n) => sameName(row.name, n)));
  // A shortened look-alike proves nothing, yet still makes the name ambiguous.
  const [hit, second] = lookAlikes;
  if (!hit || second || !names(hit).some((n) => !isCut(hit, n) && sameName(row.name, n))) return null;
  return { scripCode: hit.scripCode, name: names(hit)[0], isin: hit.isin, sourceUrl: file.url, od: 'OD-393' };
}

interface DebutRow extends KeyRowLite { listingDate: string }

/** `unread`: ids of the IPOs whose daily file failed, so only their fill is tried again. */
export type DebutFillResult = KeyFillResult & { unread: string[] };

export async function runListingDebutKeyFill(
  db: IdentityDb,
  redis: Redis | null,
  lists: { master: BseScripMaster | null; nseRows: readonly NseMasterRow[] },
  today: string,
  fetchFile: typeof fetchDailyFile = fetchDailyFile,
  only?: readonly string[]
): Promise<DebutFillResult> {
  const rows = sqlRows<Record<string, unknown>>(await db.execute(sql`
    SELECT i.id::text AS id, i.slug, i.company_name AS name, i.listing_date::text AS "listingDate", ${scraperWriteBlockSqlColumns()}
      FROM ipos i
     WHERE i.offering_type = 'IPO' AND i.status = 'LISTED' AND i.hidden_at IS NULL AND i.listing_date IS NOT NULL
       AND COALESCE(i.isin, '') = '' AND COALESCE(i.bse_scrip_code, '') = ''
       AND i.listing_date >= ${today}::date - ${DEBUT_WINDOW_DAYS}::int
     ORDER BY i.listing_date DESC, i.id`))
    .filter((r) => !scraperWriteBlockedRaw(r as never).blocked && (!only || only.includes(String(r.id))))
    .map((r): DebutRow => ({
      id: String(r.id), slug: String(r.slug), name: String(r.name), listingDate: String(r.listingDate).slice(0, 10),
      status: 'LISTED', isin: null, bseScripCode: null, cin: null, bseIpoNo: null, verifierUrl: null,
    }));
  const out: DebutFillResult = { candidates: rows.length, filled: [], failed: [], refused: [], unproven: [], unread: [] };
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
    const scrip = file.state === 'ok' ? bseDebutScrip(row, file, master) : null;
    if (!scrip) {
      out.unproven.push(row.slug);
      continue;
    }
    await writeExchangeKeys(db, redis, row, scrip, { bseScripCode: scrip.scripCode, isin: scrip.isin }, readAt, out);
  }
  // Reported as a source failure only when no file could be read at all.
  if (turn.length > 0 && out.unread.length === turn.length) out.sourceError = lastReason;
  return out;
}
