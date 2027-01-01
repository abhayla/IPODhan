/** Database side of the listing-day prices: the candidate rows and the one write both the live step and the repair use. */
import { sql } from 'drizzle-orm';
import type Redis from 'ioredis';
import { db } from '@ipodhan/shared/db';
import { FieldSourcesRepository, IPORepository } from '@ipodhan/shared';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { applyExchangeListingPrice, type ExchangeListingPriceResult } from '@ipodhan/shared/services/exchange-override';
import { getListingPerformanceKey } from '@ipodhan/shared/cache/cache-keys';
import { listingGain } from '@ipodhan/shared/utils/listing-day';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { listingPerformance } from '@ipodhan/shared/db/schema';
import type { ListingDayQuoteWrite } from '../scrapers/listing-day-quote.js';
import type { ListingDayCandidate, ListingDayPrice, ListingDayWritten } from '../scrapers/listing-day-price-step.js';
import { sharedCutNames } from './listing-day-price.js';
import { sqlRows } from './identity-db.js';
import { webClaim } from './write-source-claims.js';
import { sendOwnerAlert, type OwnerAlertResult } from './owner-notify.js';
import { redisClaims } from './live-slot-miss-monitor.js';
import { logger } from '../utils/logger.js';

export interface ListingPriceAlertDeps {
  send: (severity: 'P2', title: string, opts: { body?: string; type?: string; dedupeKey?: string }) => Promise<OwnerAlertResult>;
  isClaimed: (key: string) => Promise<boolean>;
  claim: (key: string) => Promise<void>;
}

/** One alert per IPO and pair of values. Never fails the write: the replacement is committed and audited. */
async function alertReplacedPrice(deps: ListingPriceAlertDeps, ipoId: string, source: string, result: ExchangeListingPriceResult): Promise<void> {
  const r = result.replaced!;
  const env = process.env.DEPLOY_SLOT ?? 'unknown-env';
  const was = r.oldPrice === null ? 'empty' : String(r.oldPrice);
  const key = `admin-listing-price:${env}:${ipoId}:${was}->${r.newPrice}`;
  try {
    if (await deps.isClaimed(key)) return;
    const out = await deps.send('P2', `[${env}] ${r.companyName}: ${source} replaced the admin's listing price`, {
      body: `${r.companyName} (${r.slug}): the ${source} daily file says the listing price is ${r.newPrice}; the admin had ${was}. The listing gain was worked again from it. The exchange value is live${result.ipoLocked ? ' and the IPO stays locked' : ''} (D233). Audit row ${r.auditId}.`,
      type: 'admin-listing-price',
      dedupeKey: key,
    });
    if (!out.sent) {
      logger.warn({ key, reason: out.reason }, 'D233: admin alert NOT sent; the audit row keeps the change');
      return;
    }
    await deps.claim(key);
  } catch (error) {
    logger.warn({ key, error: error instanceof Error ? error.message : String(error) }, 'D233: admin alert step failed; the audit row keeps the change');
  }
}

export const LISTING_DAY_TOOL = 'listing-day-price';

/** IPOs an admin locked, or whose listing price an admin holds: the report step writes no price on them. */
export async function loadListingPriceBlockedIds(): Promise<Set<string>> {
  const rows = sqlRows<{ id: string; held: boolean } & Parameters<typeof scraperWriteBlockedRaw>[0]>(await db.execute(sql`
    SELECT i.id::text AS id, ${scraperWriteBlockSqlColumns()},
           EXISTS (SELECT 1 FROM field_protection_metadata h WHERE h.ipo_id = i.id AND h.table_name = 'listing_performance'
             AND h.field_name IN ('listingPrice', 'listingOpenPrice') AND h.is_protected) AS held
      FROM ipos i`));
  return new Set(rows.filter((r) => r.held === true || scraperWriteBlockedRaw(r).locked).map((r) => r.id));
}

export async function loadListingDayRows(): Promise<ListingDayCandidate[]> {
  const rows = sqlRows<Record<string, unknown>>(await db.execute(sql`
    SELECT i.id::text AS id, i.slug, i.company_name AS "companyName", i.offering_type::text AS "offeringType",
           i.listing_date::text AS "listingDate", NULLIF(i.isin, '') AS isin, NULLIF(i.bse_scrip_code, '') AS "bseScripCode",
           NULLIF(i.symbol, '') AS symbol, COALESCE(p.issue_price,
             CASE WHEN i.price_range_min = i.price_range_max THEN i.price_range_max END)::float8 AS "issuePrice",
           i.price_range_min::float8 AS "priceBandMin", i.price_range_max::float8 AS "priceBandMax", i.segment::text AS segment,
           i.listing_exchanges AS "listingExchanges", d.designated_exchange AS "designatedExchange",
           p.data_source::text AS "storedSource", p.listing_price::float8 AS "storedListingPrice", p.listing_open_price::text AS "storedOpen", p.listing_close_price::text AS "storedClose", p.listing_high_price::text AS "storedHigh", p.listing_low_price::text AS "storedLow",
           EXISTS (SELECT 1 FROM field_protection_metadata h WHERE h.ipo_id = i.id AND h.table_name = 'listing_performance'
             AND h.field_name IN ('listingPrice', 'listingOpenPrice') AND h.is_protected) AS "adminHeld",
           os.source::text AS "openSource", os.data_lineage->>'tool' AS "openTool",
           os.data_lineage->>'confirmedBy' AS "confirmedBy", os.data_lineage->>'confirmedValue' AS "confirmedValue",
           cs.source::text AS "closeSource", cs.data_lineage->>'tool' AS "closeTool",
           i.close_date::text AS "closeDate",
           ${scraperWriteBlockSqlColumns()},
           (EXISTS (SELECT 1 FROM field_protection_metadata h WHERE h.ipo_id = i.id AND h.table_name = 'ipos'
                  AND h.field_name = 'listingDate' AND h.is_protected)
             OR EXISTS (SELECT 1 FROM field_sources s WHERE s.ipo_id = i.id AND s.table_name = 'ipos' AND s.row_key = ''
                  AND s.field_name = 'listingDate' AND s.source = 'ADMIN')) AS "dateHeld"
      FROM ipos i
      LEFT JOIN ipo_details d ON d.ipo_id = i.id
      LEFT JOIN listing_performance p ON p.ipo_id = i.id
      LEFT JOIN field_sources os ON os.ipo_id = i.id AND os.table_name = 'listing_performance' AND os.row_key = ''
        AND os.field_name = 'listingPrice'
      LEFT JOIN field_sources cs ON cs.ipo_id = i.id AND cs.table_name = 'listing_performance' AND cs.row_key = ''
        AND cs.field_name = 'listingClosePrice'
     WHERE i.listing_date IS NOT NULL AND i.status IN ('LISTED', 'CLOSED')
     ORDER BY i.listing_date DESC, i.id`));
  // An admin's lock or hide holds the date as well as a hand-set value (OD-102, §9.2 item 23).
  // Every company of ours, not only the dated ones: an upcoming look-alike makes a cut name ambiguous too.
  const cutShared = sharedCutNames(sqlRows<{ id: string; companyName: string }>(await db.execute(sql`
    SELECT id::text AS id, company_name AS "companyName" FROM ipos WHERE offering_type = 'IPO' AND hidden_at IS NULL`)));
  return rows.map((r) => ({
    ...r,
    cutNameShared: cutShared.has(r.id as string),
    ipoLocked: scraperWriteBlockedRaw(r).locked,
    hidden: scraperWriteBlockedRaw(r).hidden,
    dateHeld: r.dateHeld === true || scraperWriteBlockedRaw(r).blocked,
    fileConfirmedBy:
      // An admin save keeps the file's tool on the record: only the value-matched mark below confirms an admin's price.
      r.openTool === LISTING_DAY_TOOL && r.openSource !== 'ADMIN'
        ? r.openSource
        : Number(r.confirmedValue) === Number(r.storedListingPrice) ? r.confirmedBy : null,
    closeUnconfirmed: !!r.closeSource && r.closeSource !== 'ADMIN' && r.closeTool !== LISTING_DAY_TOOL,
  })) as unknown as ListingDayCandidate[];
}

export const LISTING_DAY_QUOTE_TOOL = 'listing-day-quote';

/**
 * Writes the intraday listing price and closing price into blanks only. A hold, a lock, a hidden IPO, an admin's
 * price or a figure already stored keeps what is there. The daily file later confirms or replaces both (D216).
 */
export function listingDayQuoteWriter(redis: Redis) {
  return async (c: ListingDayCandidate, q: ListingDayQuoteWrite): Promise<ListingDayWritten> => {
    const nothing = { open: false, close: false };
    const written = await db.transaction(async (tx) => {
      const block = sqlRows<Parameters<typeof scraperWriteBlockedRaw>[0]>(await tx.execute(
        sql`SELECT ${scraperWriteBlockSqlColumns()} FROM ipos WHERE id = ${c.id}::uuid FOR NO KEY UPDATE`))[0];
      const state = scraperWriteBlockedRaw(block);
      if (!block || state.hidden || state.locked) return nothing;
      const held = sqlRows(await tx.execute(sql`SELECT 1 FROM field_protection_metadata
        WHERE ipo_id = ${c.id}::uuid AND table_name = 'listing_performance' AND is_protected
          AND field_name IN ('listingPrice', 'listingOpenPrice', 'listingGainPercent', 'listingClosePrice')`));
      if (held.length > 0) return nothing;
      const [stored] = sqlRows<{ price: number | null; open: number | null; close: number | null; source: string | null }>(await tx.execute(sql`
        SELECT listing_price::float8 AS price, listing_open_price::float8 AS open, listing_close_price::float8 AS close, data_source::text AS source
          FROM listing_performance WHERE ipo_id = ${c.id}::uuid FOR UPDATE`));
      if (stored?.source === 'MANUAL' && Number(stored.price) > 0) return nothing;
      const open = !(Number(stored?.open) > 0);
      const price = open ? q.open : Number(stored!.open);
      const close = q.close !== null && !(Number(stored?.close) > 0 && Number(stored?.open) > 0);
      if (!open && !close) return nothing;
      const gain = q.issuePrice ? listingGain(price, q.issuePrice) : null;
      const figures = {
        ...(open
          // A MANUAL row with no price (the admin typed only an issue price) must not turn this quote into an admin's price.
          ? { dataSource: 'SCRAPER' as const, listingPrice: price, listingOpenPrice: price.toFixed(2), listingGainPercent: gain === null ? null : gain.toFixed(2), ...(q.issuePrice ? { issuePrice: q.issuePrice } : {}) }
          : {}),
        ...(close ? { listingClosePrice: q.close!.toFixed(2) } : {}),
      };
      await tx
        .insert(listingPerformance)
        .values({ ipoId: c.id, symbol: c.symbol, companyName: c.companyName, listingDate: c.listingDate, dataSource: 'SCRAPER', ...figures })
        .onConflictDoUpdate({ target: listingPerformance.ipoId, set: { ...figures, lastUpdated: sql`now()` } });
      const sources = new FieldSourcesRepository(tx, redis);
      for (const [fieldName, value] of [['listingPrice', open ? price : null], ['listingClosePrice', close ? q.close : null]] as const) {
        if (value === null) continue;
        await sources.trackFieldUpdate({
          ipoId: c.id, tableName: 'listing_performance', fieldName, source: q.exchange, confidence: 90, incomingValue: value.toFixed(2),
          previousValue: null, dataLineage: { tool: LISTING_DAY_QUOTE_TOOL, url: q.url }, updatedBy: LISTING_DAY_QUOTE_TOOL,
        });
      }
      return { open, close };
    });
    if (written.open || written.close) {
      await new IPORepository(db, redis).invalidateIpoCache(c.id, c.slug);
      await redis.del(getListingPerformanceKey(c.id)).catch(() => undefined);
      await redis.del(`ipo:detail:${c.slug}`).catch(() => undefined);
    }
    return written;
  };
}

/** Writes the open (as the listing price), high, low, close and gain; fills a blank ISIN from the same file row when proven. */
export function listingDayWriter(redis: Redis, readAt: () => Date = () => new Date(), alerts?: ListingPriceAlertDeps) {
  const alertDeps = alerts ?? { send: sendOwnerAlert, ...redisClaims(redis as never) };
  const dropCaches = async (c: ListingDayCandidate): Promise<void> => {
    await new IPORepository(db, redis).invalidateIpoCache(c.id, c.slug);
    await redis.del(getListingPerformanceKey(c.id)).catch(() => undefined);
    await redis.del(`ipo:detail:${c.slug}`).catch(() => undefined);
  };
  return async (c: ListingDayCandidate, price: ListingDayPrice): Promise<ListingDayWritten> => {
    const nothing = { open: false, close: false };
    const at = readAt();
    const stamp = (repo: FieldSourcesRepository, tableName: string, fieldName: string, value: string, previous: string | null) =>
      repo.trackFieldUpdate({
        ipoId: c.id, tableName, fieldName, source: price.exchange, confidence: 95, previousValue: previous, incomingValue: value,
        dataLineage: { tool: LISTING_DAY_TOOL, url: price.url }, updatedBy: LISTING_DAY_TOOL,
      });
    // The mark that the daily file confirmed a figure. An unchanged figure carries no previous value: with one,
    // `trackFieldUpdate` keeps the earlier source and the row would never read as confirmed.
    const confirm = async (fieldName: 'listingPrice' | 'listingClosePrice', value: number, stored: string | number | null | undefined, storedSource: string | null | undefined, saved: unknown) => {
      if (Number(saved) !== value) return;
      const changed = Number(stored) > 0 && Number(stored) !== value;
      await new FieldSourcesRepository(db, redis).trackFieldUpdate({
        ipoId: c.id, tableName: 'listing_performance', fieldName, source: price.exchange, confidence: 95, incomingValue: value.toFixed(2),
        previousValue: changed ? Number(stored).toFixed(2) : null,
        previousSource: changed ? ((storedSource ?? undefined) as never) : undefined,
        dataLineage: { tool: LISTING_DAY_TOOL, url: price.url }, updatedBy: LISTING_DAY_TOOL,
      });
    };
    if (c.movedFrom) {
      const held = await db.transaction(async (tx) => {
        const { dropped } = await new IPORepository(tx, redis).updateReportingHolds(c.id, { listingDate: c.listingDate }, {
          honourProtection: { source: LISTING_DAY_TOOL }, claim: webClaim(price.exchange, price.url, at),
        });
        if (dropped.includes('listingDate')) return true;
        await stamp(new FieldSourcesRepository(tx, redis), 'ipos', 'listingDate', c.listingDate, c.movedFrom!);
        return false;
      });
      // An admin hold placed since the read: the price belongs to the day that was not accepted, so nothing is written.
      if (held) return nothing;
    }
    // D233: an admin's hold or lock does not keep the exchange's listing price out. The gain is worked from the
    // stored issue price, which is never written here.
    const released = await applyExchangeListingPrice(db as never, {
      ipoId: c.id, open: price.open, source: price.exchange, url: price.url, tool: LISTING_DAY_TOOL,
      gainPercent: Number(c.issuePrice) > 0 ? listingGain(price.open, Number(c.issuePrice)) : price.gainPercent,
      day: { symbol: c.symbol, listingDate: c.listingDate, issuePrice: price.issuePrice, high: price.high, low: price.low, close: price.close },
    });
    if (released.hidden) return nothing;
    // Now, not at the end: a later write that fails must not leave readers on the old cached price.
    const { replaced, filled } = released;
    if (replaced || Object.values(filled).some(Boolean)) await dropCaches(c);
    if (replaced && replaced.oldPrice !== replaced.newPrice) await alertReplacedPrice(alertDeps, c.id, price.exchange, released);
    // A locked IPO keeps every stored figure; its blanks were filled above.
    if (released.ipoLocked) return { open: !!replaced || filled.price, close: filled.close };
    if (released.fieldHeld) {
      const kept = await new ListingPerformanceRepository(db, redis).upsert({
        ipoId: c.id,
        listingHighPrice: price.high.toFixed(2),
        listingLowPrice: price.low.toFixed(2),
        listingClosePrice: price.close.toFixed(2),
        // The admin holds the price, not the day it traded on.
        ...(c.movedFrom ? { listingDate: c.listingDate } : {}),
      });
      await confirm('listingClosePrice', price.close, c.storedClose, c.closeSource, kept?.listingClosePrice);
      await dropCaches(c);
      return { open: !!released.replaced, close: Number(kept?.listingClosePrice) === price.close };
    }
    const saved = await new ListingPerformanceRepository(db, redis).upsert({
      ipoId: c.id,
      symbol: c.symbol,
      companyName: c.companyName,
      listingDate: c.listingDate,
      listingPrice: price.open,
      // Omitted when unknown, so a stored issue price is never blanked.
      ...(price.issuePrice === null ? {} : { issuePrice: price.issuePrice }),
      listingGainPercent: price.gainPercent === null ? null : price.gainPercent.toFixed(2),
      listingOpenPrice: price.open.toFixed(2),
      listingHighPrice: price.high.toFixed(2),
      listingLowPrice: price.low.toFixed(2),
      listingClosePrice: price.close.toFixed(2),
      dataSource: 'SCRAPER',
    });
    await confirm('listingPrice', price.open, c.storedListingPrice, c.openSource, saved?.listingPrice);
    await confirm('listingClosePrice', price.close, c.storedClose, c.closeSource, saved?.listingClosePrice);
    if (!c.isin && price.isinProven) {
      await db.transaction(async (tx) => {
        // Blank at write time, and one ISIN belongs to one IPO row (as the identity key fill).
        const free = sqlRows(await tx.execute(sql`
          SELECT 1 FROM ipos i WHERE i.id = ${c.id}::uuid AND COALESCE(i.isin, '') = ''
             AND NOT EXISTS (SELECT 1 FROM ipos o WHERE o.id <> i.id AND o.offering_type = 'IPO' AND o.isin = ${price.isin})
             FOR NO KEY UPDATE`));
        if (free.length === 0) return;
        const { dropped } = await new IPORepository(tx, redis).updateReportingHolds(c.id, { isin: price.isin } as never, {
          honourProtection: { source: LISTING_DAY_TOOL }, claim: webClaim(price.exchange, price.url, at),
        });
        if (!dropped.includes('isin')) await stamp(new FieldSourcesRepository(tx, redis), 'ipos', 'isin', price.isin, null);
      });
    }
    await dropCaches(c);
    return { open: Number(saved?.listingPrice) === price.open, close: Number(saved?.listingClosePrice) === price.close };
  };
}
