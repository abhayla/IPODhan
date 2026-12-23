/**
 * Once a day: every LISTED row against the exchanges' own lists (`decideListedIdentity`), so a board or the NSE
 * symbol the issue feeds never state after the close still reaches the page. Adds only; admin holds win. A run that would change
 * more rows than `MAX_ROWS_PER_RUN` writes nothing, so a broken exchange file cannot rewrite the site.
 */
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { IPORepository, FieldSourcesRepository } from '@ipodhan/shared';
import { ipoIdentifierAliases } from '@ipodhan/shared/db/schema';
import { moveNseKeys } from '@ipodhan/shared/services/admin-identifier-alias';
import { rebuildIpoPlanInTx, type PlanManifest } from '@ipodhan/shared/services/plan-invalidating-rebuild';
import { DEFAULT_IDENTITY_RULES, type IdentityRules } from '@ipodhan/shared/write-path';
import { fetchNseEquityMasters, fetchNseTrustMasterRows, type NseMasterRow } from '../scrapers/nse-equity-master.js';
import { fetchBseScripMaster, BSE_SCRIP_LIST_URL, type BseScripMaster } from '../scrapers/bse-scrip-master.js';
import { loadFieldManifest } from '../config/field-manifest-loader.js';
import { decideListedIdentity, type ListedDecision } from './listed-exchange-decision.js';
import { holdsListingSet, type ListingExchange } from './listing-exchange-resolution.js';
import { sqlRows, type IdentityDb } from './identity-db.js';
import { webClaim } from './write-source-claims.js';
import { logger } from '../utils/logger.js';

export const LISTED_SYNC_TOOL = 'listed-exchange-sync';
/** A list shorter than this was not read in full; syncing from it would report a partial day as done. */
const MIN_NSE_ROWS_PER_BOARD = 100;
const MIN_BSE_SCRIPS = 3000;
export const MAX_ROWS_PER_RUN = 25;
const NSE_LIST_URL: Record<NseMasterRow['board'], string> = {
  MAIN: 'https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv',
  SME: 'https://nsearchives.nseindia.com/emerge/corporates/content/SME_EQUITY_L.csv',
  TRUST: 'https://nsearchives.nseindia.com/content/equities/',
};

export interface ExchangeLists { nse: readonly NseMasterRow[]; bse: BseScripMaster }

export async function fetchExchangeLists(): Promise<ExchangeLists> {
  const equity = await fetchNseEquityMasters();
  // The NSE reader swallows its fetch errors, so a missing file shows only as a short list.
  for (const board of ['MAIN', 'SME'] as const) {
    const n = equity.rows.filter((r) => r.board === board).length;
    if (n < MIN_NSE_ROWS_PER_BOARD) throw new Error(`NSE ${board} equity list gave ${n} rows`);
  }
  const bse = await fetchBseScripMaster();
  if (bse.rows.length < MIN_BSE_SCRIPS) throw new Error(`BSE scrip list gave ${bse.rows.length} rows`);
  return { nse: [...equity.rows, ...(await fetchNseTrustMasterRows())], bse };
}

interface SyncRow {
  id: string; slug: string; companyName: string; segment: string | null; isin: string; symbol: string | null;
  stored: string[]; storedSource: string | null; symbolSource: string | null; documentExchanges: string[] | null;
}

async function listedRows(db: IdentityDb): Promise<SyncRow[]> {
  return sqlRows<SyncRow>(await db.execute(sql`
    SELECT i.id::text AS id, i.slug, i.company_name AS "companyName", i.segment::text AS segment, upper(i.isin) AS isin,
           i.symbol, COALESCE(i.listing_exchanges, '[]'::jsonb) AS stored,
           (SELECT f.source::text FROM field_sources f WHERE f.ipo_id = i.id AND f.table_name = 'ipos'
               AND f.row_key = '' AND f.field_name = 'listingExchanges') AS "storedSource",
           (SELECT f.source::text FROM field_sources f WHERE f.ipo_id = i.id AND f.table_name = 'ipos'
               AND f.row_key = '' AND f.field_name = 'symbol') AS "symbolSource",
           (SELECT d.exchanges FROM ipo_details d WHERE d.ipo_id = i.id) AS "documentExchanges"
      FROM ipos i
     WHERE i.status = 'LISTED' AND i.offering_type IN ('IPO', 'FPO', 'REITS', 'INVITS') AND i.hidden_at IS NULL
       AND COALESCE(i.isin, '') <> ''
     ORDER BY i.slug`));
}

class NotWritten extends Error {}

/** One row, one transaction: the symbol's old value and NSE keys move with it, the plan follows the exchange list. */
async function applyRow(
  db: IdentityDb, redis: Redis, row: SyncRow, decision: ListedDecision, urls: { nse: string | null }, readAt: Date,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [cur] = sqlRows<{ symbol: string | null; stored: string[] }>(await tx.execute(sql`
      SELECT symbol, COALESCE(listing_exchanges, '[]'::jsonb) AS stored FROM ipos WHERE id = ${row.id} FOR NO KEY UPDATE`));
    if (!cur || cur.symbol !== row.symbol || JSON.stringify(cur.stored) !== JSON.stringify(row.stored)) {
      throw new NotWritten('changed since it was read');
    }
    const patch: { symbol?: string; listingExchanges?: ListingExchange[] } = {
      ...(decision.symbol ? { symbol: decision.symbol } : {}),
      ...(decision.exchanges ? { listingExchanges: decision.exchanges } : {}),
    };
    const oldSymbol = row.symbol?.trim().toUpperCase() || null;
    if (decision.symbol && oldSymbol && oldSymbol !== decision.symbol) {
      // OD-85: the ACTIVE NSE issue key pins ipos.symbol, so it moves first; the old value keeps matching as an alias.
      const reason = `${LISTED_SYNC_TOOL}: NSE lists this ISIN as ${decision.symbol}`;
      await moveNseKeys(tx as never, row.id, oldSymbol, decision.symbol, LISTED_SYNC_TOOL, reason, 'LISTED_SYNC');
      await tx.insert(ipoIdentifierAliases).values({ ipoId: row.id, kind: 'SYMBOL', value: oldSymbol, reason });
    }
    const repo = new IPORepository(tx, redis);
    const source = decision.symbol || decision.exchanges?.some((e) => e === 'NSE' && !row.stored.includes(e)) ? 'NSE' : 'BSE';
    const sourceUrl = source === 'NSE' ? urls.nse : BSE_SCRIP_LIST_URL;
    const { dropped } = await repo.updateReportingHolds(row.id, patch, {
      honourProtection: { source: LISTED_SYNC_TOOL },
      claim: webClaim(source, sourceUrl, readAt),
      inTx: decision.exchanges
        ? async (inner, before) => {
            await rebuildIpoPlanInTx(inner as never, row.id, loadFieldManifest() as unknown as PlanManifest, before as never);
            await repo.mirrorListingExchangesToDetails(inner as never, row.id, decision.exchanges!);
          }
        : undefined,
    });
    const refused = Object.keys(patch).filter((f) => dropped.includes(f));
    if (refused.length > 0) throw new NotWritten(`held: ${refused.join(', ')}`);

    const stamps: Array<{ fieldName: string; source: 'NSE' | 'BSE'; previousValue: string | null; incomingValue: string }> = [];
    if (decision.symbol) stamps.push({ fieldName: 'symbol', source: 'NSE', previousValue: row.symbol, incomingValue: decision.symbol });
    // A document that holds the set keeps holding it (OD-129).
    if (decision.exchanges && !holdsListingSet(row.storedSource ?? undefined)) {
      stamps.push({ fieldName: 'listingExchanges', source, previousValue: JSON.stringify(row.stored), incomingValue: JSON.stringify(decision.exchanges) });
    }
    for (const stamp of stamps) {
      const stamped = await new FieldSourcesRepository(tx, redis).trackFieldUpdate({
        ipoId: row.id, tableName: 'ipos', ...stamp, confidence: 95,
        dataLineage: { tool: LISTED_SYNC_TOOL, method: stamp.source === 'NSE' ? 'NSE_EQUITY_LIST' : 'BSE_SCRIP_MASTER' }, updatedBy: LISTED_SYNC_TOOL,
      });
      if (!stamped) throw new Error(`provenance row of ${row.slug} ${stamp.fieldName} was not written; nothing written`);
    }
  });
}

export interface ListedSyncResult {
  candidates: number;
  changed: Array<{ slug: string; symbol?: string; exchanges?: ListingExchange[] }>;
  held: Array<{ slug: string; reasons: string[] }>;
  failed: string[];
  /** Rows the run would have changed, when that exceeded the limit and nothing was written. */
  aborted?: number;
  /** Stored boards no exchange list holds; kept on the row. */
  unlisted: Array<{ slug: string; exchanges: ListingExchange[] }>;
}

export async function runListedExchangeSync(
  db: IdentityDb, redis: Redis, lists: ExchangeLists,
  opts: { maxRows?: number; rules?: Pick<IdentityRules, 'link.name_min'> } = {},
): Promise<ListedSyncResult> {
  // app-clock-ok: read time of the lists for the gate's provenance, never ordered against a database time
  const readAt = new Date();
  const nseByIsin = new Map(lists.nse.filter((r) => r.isin).map((r) => [r.isin, r]));
  const rows = await listedRows(db);
  const out: ListedSyncResult = { candidates: rows.length, changed: [], held: [], failed: [], unlisted: [] };
  const planned: Array<{ row: SyncRow; decision: ListedDecision; nse: NseMasterRow | null }> = [];
  for (const row of rows) {
    const nse = nseByIsin.get(row.isin) ?? null;
    const decision = decideListedIdentity(row, { nse, bse: lists.bse.byIsin.get(row.isin) ?? null }, (opts.rules ?? DEFAULT_IDENTITY_RULES)['link.name_min']);
    if (decision.held.length > 0) out.held.push({ slug: row.slug, reasons: decision.held });
    if (decision.unlisted) out.unlisted.push({ slug: row.slug, exchanges: decision.unlisted });
    if (decision.symbol || decision.exchanges) planned.push({ row, decision, nse });
  }
  if (out.unlisted.length > 0) logger.warn({ rows: out.unlisted }, 'Listed rows show a board whose list does not hold them; kept');
  if (planned.length > (opts.maxRows ?? MAX_ROWS_PER_RUN)) {
    out.aborted = planned.length;
    return out;
  }
  for (const { row, decision, nse } of planned) {
    try {
      await applyRow(db, redis, row, decision, { nse: nse ? NSE_LIST_URL[nse.board] : null }, readAt);
      out.changed.push({ slug: row.slug, symbol: decision.symbol, exchanges: decision.exchanges });
      // A document-held set gets no new provenance row, so this line is the record of old, new and source.
      logger.info({
        slug: row.slug,
        ...(decision.symbol ? { symbol: { old: row.symbol, new: decision.symbol, source: nse ? NSE_LIST_URL[nse.board] : null } } : {}),
        ...(decision.exchanges ? { listingExchanges: { old: row.stored, new: decision.exchanges, source: [nse ? NSE_LIST_URL[nse.board] : null, BSE_SCRIP_LIST_URL] } } : {}),
      }, 'Listed exchange sync changed a row');
      await new IPORepository(db, redis).invalidateIpoCache(row.id, row.slug);
      await redis.del(`ipo:detail:${row.slug}`).catch(() => undefined);
    } catch (error) {
      if (error instanceof NotWritten) {
        out.held.push({ slug: row.slug, reasons: [error.message] });
        continue;
      }
      const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
      out.failed.push(`${row.slug}: ${error instanceof Error ? error.message : String(error)}${cause?.message ? ` (${cause.code ?? ''} ${cause.message})` : ''}`);
    }
  }
  return out;
}
