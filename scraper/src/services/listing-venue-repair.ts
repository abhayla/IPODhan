/** Row E-nse-listed-flag-wrong: the database half of scripts/repair-listing-venues.ts. */
import { sql, eq, and } from 'drizzle-orm';
import { db, IPORepository } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { HeldByAdminError, lockAndReadFieldHolds } from '@ipodhan/shared/services/field-hold';
import { rebuildIpoPlanInTx, type PlanManifest } from '@ipodhan/shared/services/plan-invalidating-rebuild';
import { loadFieldManifest } from '../config/field-manifest-loader.js';
import type { ListingExchange } from './listing-exchange-resolution.js';
import type { VenueRow } from './listing-venue-evidence.js';

export const LISTING_VENUE_REPAIR_TOOL = 'repair-listing-venues';

export type StoredVenueRow = VenueRow & {
  id: string; slug: string; segment: string | null; stored: string[]; storedSource: string | null;
};

export async function findTwoVenueRows(conn: typeof db): Promise<StoredVenueRow[]> {
  // A week after listing, so a new issue is already in the exchanges' lists.
  const result = await conn.execute(sql`
    SELECT (SELECT f.source::text FROM field_sources f WHERE f.ipo_id = ipos.id AND f.table_name = 'ipos'
              AND f.row_key = '' AND f.field_name = 'listingExchanges') AS "storedSource",
           id::text AS id, slug, company_name AS "companyName", segment::text AS segment, isin, symbol,
           bse_scrip_code AS "bseScripCode", listing_exchanges AS stored
      FROM ipos
     WHERE status = 'LISTED' AND offering_type = 'IPO' AND hidden_at IS NULL
       AND jsonb_array_length(CASE WHEN jsonb_typeof(listing_exchanges) = 'array' THEN listing_exchanges ELSE '[]'::jsonb END) > 1
       AND listing_date < CURRENT_DATE - 7
     ORDER BY slug`);
  return (result as unknown as { rows: StoredVenueRow[] }).rows;
}

/**
 * One row, one transaction, through the repository's hold-aware door: refuses if the list moved since it was
 * planned, rebuilds the field plan (the exchanges are a plan input) and keeps ipo_details.exchanges equal.
 */
export async function applyListingVenueRepair(
  database: typeof db,
  redis: ConstructorParameters<typeof IPORepository>[1],
  row: StoredVenueRow,
  value: ListingExchange[],
): Promise<'WRITTEN' | 'HELD'> {
  const repo = new IPORepository(database, redis);
  // The repository wraps what `inTx` throws, so the hold is remembered here.
  let held = false;
  try {
    const { dropped } = await repo.updateReportingHolds(row.id, { listingExchanges: value }, {
      inTx: async (txRaw, before) => {
        const tx = txRaw as unknown as typeof db;
        // Throwing rolls the whole row back: value, provenance, details and plan together (OD-131).
        for (const [table, field] of [['ipos', 'listingExchanges'], ['ipo_details', 'exchanges']] as const) {
          const hold = (await lockAndReadFieldHolds(tx as never, [row.id], table)).get(row.id);
          if (!hold || hold.hidden || hold.writeBlocked || hold.protectedFields.has(field)) {
            held = true;
            throw new HeldByAdminError(row.id, [field]);
          }
        }
        if (JSON.stringify(before.listingExchanges) !== JSON.stringify(row.stored)) throw new Error(`${row.slug}: changed since it was planned`);
        await rebuildIpoPlanInTx(tx as never, row.id, loadFieldManifest() as unknown as PlanManifest, before as never);
        await tx.delete(schema.fieldSources).where(
          and(eq(schema.fieldSources.ipoId, row.id), eq(schema.fieldSources.tableName, 'ipos'), eq(schema.fieldSources.fieldName, 'listingExchanges')));
        if (value.length === 1) {
          await tx.insert(schema.fieldSources).values({
            ipoId: row.id, tableName: 'ipos', fieldName: 'listingExchanges', source: value[0], confidence: 100,
            previousValue: JSON.stringify(row.stored), previousSource: row.storedSource as never, updatedBy: LISTING_VENUE_REPAIR_TOOL,
            dataLineage: { tool: LISTING_VENUE_REPAIR_TOOL, method: 'EXCHANGE_LISTS' } as never,
          });
        }
        await repo.mirrorListingExchangesToDetails(txRaw as never, row.id, value);
      },
    });
    return dropped.includes('listingExchanges') ? 'HELD' : 'WRITTEN';
  } catch (e) {
    if (held) return 'HELD';
    throw e;
  }
}
