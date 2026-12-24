/**
 * OD-327: the exchange code or ISIN of a listed IPO that has neither, of any age, proven by the exchange's own list
 * on two facts together: the company's name and the listing date. A name alone still joins nothing (OD-69).
 */
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { nameSimilarity } from '@ipodhan/shared/write-path';
import { scraperWriteBlockedRaw, scraperWriteBlockSqlColumns } from '@ipodhan/shared/services/scraper-write-block';
import type { BseScripMaster } from '../scrapers/bse-scrip-master.js';
import type { NseMasterRow } from '../scrapers/nse-equity-master.js';
import { fetchDailyFile } from '../scrapers/exchange-daily-file.js';
import { SAME_NAME, type DailyRow } from './listing-day-price.js';
import { writeExchangeKeys, nseListUrl, type KeyFillResult, type KeyRowLite, type KeyScrip } from './identity-daily.js';
import { sqlRows, type IdentityDb } from './identity-db.js';

/** One daily file each; the pool is walked in turn, so a row that never matches cannot take every read. */
export const DEBUT_FILES_PER_RUN = 10;
/** A short code shorter than this is too little of a name. */
const MIN_CODE_LETTERS = 6;

const compact = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
// Never the looser page-link threshold: two companies listing on one day can share most of a name (Capital and Jana
// Small Finance Bank score 0.86).
const sameName = (a: string, b: string): boolean => nameSimilarity(a, b) >= SAME_NAME;

/** NSE's equity lists state each security's listing date. */
export function nseListedScrip(row: { name: string; listingDate: string }, nseRows: readonly NseMasterRow[]): KeyScrip | null {
  const hits = nseRows.filter((r) => r.board !== 'TRUST' && r.isin && r.listingIso === row.listingDate && sameName(row.name, r.name));
  return hits.length === 1 ? { scripCode: '', name: hits[0].name, isin: hits[0].isin, sourceUrl: nseListUrl(hits[0].board), exchange: 'NSE', od: 'OD-327' } : null;
}

/**
 * The one equity whose first BSE trading day (previous close 0) is this listing date and whose name is this company.
 * The full name is BSE's scrip master's, else the daily file's. Files before July 2024 print only a short code, so a
 * company the master no longer holds is matched when that code is the start of its name.
 */
export function bseDebutScrip(
  row: { name: string; listingDate: string },
  file: { url: string; rows: readonly DailyRow[] },
  master: Pick<BseScripMaster, 'byIsin'>
): KeyScrip | null {
  const hits = file.rows.filter((r) => {
    if (r.exchange !== 'BSE' || r.date !== row.listingDate || r.prevClose !== 0 || !r.isin.startsWith('INE')) return false;
    const full = master.byIsin.get(r.isin)?.name ?? r.name;
    if (full) return sameName(row.name, full);
    const code = compact(r.symbol);
    return code.length >= MIN_CODE_LETTERS && compact(row.name).startsWith(code);
  });
  if (hits.length !== 1) return null;
  const [hit] = hits;
  return { scripCode: hit.scripCode, name: master.byIsin.get(hit.isin)?.name ?? hit.name ?? hit.symbol, isin: hit.isin, sourceUrl: file.url, od: 'OD-327' };
}

interface DebutRow extends KeyRowLite { listingDate: string }

export async function runListingDebutKeyFill(
  db: IdentityDb,
  redis: Redis | null,
  lists: { master: BseScripMaster; nseRows: readonly NseMasterRow[] },
  today: string,
  fetchFile: typeof fetchDailyFile = fetchDailyFile
): Promise<KeyFillResult> {
  const rows = sqlRows<Record<string, unknown>>(await db.execute(sql`
    SELECT i.id::text AS id, i.slug, i.company_name AS name, i.listing_date::text AS "listingDate", ${scraperWriteBlockSqlColumns()}
      FROM ipos i
     WHERE i.offering_type = 'IPO' AND i.status = 'LISTED' AND i.hidden_at IS NULL AND i.listing_date IS NOT NULL
       AND COALESCE(i.isin, '') = '' AND COALESCE(i.bse_scrip_code, '') = ''
     ORDER BY i.listing_date DESC, i.id`))
    .filter((r) => !scraperWriteBlockedRaw(r as never).blocked)
    .map((r): DebutRow => ({
      id: String(r.id), slug: String(r.slug), name: String(r.name), listingDate: String(r.listingDate).slice(0, 10),
      status: 'LISTED', isin: null, bseScripCode: null, cin: null, bseIpoNo: null, verifierUrl: null,
    }));
  const out: KeyFillResult = { candidates: rows.length, filled: [], failed: [], refused: [], unproven: [] };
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
    // A dual listing: once it has an ISIN no later fill would look at an old row, so BSE's code is taken now.
    const bse = lists.master.byIsin.get(scrip.isin);
    if (bse?.scripCode) {
      const both = { scripCode: bse.scripCode, name: bse.name, isin: scrip.isin, od: 'OD-327' };
      await writeExchangeKeys(db, redis, row, both, { bseScripCode: bse.scripCode }, readAt, out);
    }
  }
  const start = onBse.length ? (Math.floor(Date.parse(today) / 86_400_000) * DEBUT_FILES_PER_RUN) % onBse.length : 0;
  const turn = [...onBse.slice(start), ...onBse.slice(0, start)].slice(0, DEBUT_FILES_PER_RUN);
  let unread = 0;
  let lastReason = '';
  for (const row of turn) {
    const file = await fetchFile('BSE', row.listingDate);
    if (file.state === 'failed') {
      unread++;
      lastReason = file.reason;
      out.failed.push(`${row.slug}: ${file.reason}`);
      continue;
    }
    const scrip = file.state === 'ok' ? bseDebutScrip(row, file, lists.master) : null;
    if (!scrip) {
      out.unproven.push(row.slug);
      continue;
    }
    await writeExchangeKeys(db, redis, row, scrip, { bseScripCode: scrip.scripCode, isin: scrip.isin }, readAt, out);
  }
  // Only an outage holds the day open: one date whose file always fails must not repeat the whole day every wake.
  if (turn.length > 0 && unread === turn.length) out.sourceError = lastReason;
  return out;
}
