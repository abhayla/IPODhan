/** Row E-ipo-details-exchanges-both: the database half of scripts/repair-details-exchanges.ts. */
import { sql, eq } from 'drizzle-orm';
import { db } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import { decideDetailsExchanges, type DetailsExchangesRow } from './details-exchanges-decision.js';

export const DETAILS_EXCHANGES_REPAIR_TOOL = 'repair-details-exchanges';

export type StoredDetailsRow = DetailsExchangesRow & { id: string; slug: string; status: string };

export async function findTwoBoardDetailRows(conn: typeof db): Promise<StoredDetailsRow[]> {
  const result = await conn.execute(sql`
    SELECT i.id::text AS id, i.slug, i.status::text AS status, i.segment::text AS segment,
           i.listing_exchanges AS listing, d.exchanges AS details,
           (SELECT f.source::text FROM field_sources f WHERE f.ipo_id = i.id AND f.table_name = 'ipo_details'
              AND f.row_key = '' AND f.field_name = 'exchanges') AS "detailsSource"
      FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id
     WHERE i.hidden_at IS NULL AND d.exchanges @> ARRAY['NSE','BSE']::text[]
     ORDER BY i.slug`);
  return (result as unknown as { rows: StoredDetailsRow[] }).rows;
}

/** One row, one transaction, under the field-hold lock; the decision is taken again on the locked values. */
export async function applyDetailsExchangesRepair(database: typeof db, id: string): Promise<'WRITTEN' | 'HELD' | 'UNCHANGED'> {
  return database.transaction(async (txRaw) => {
    const tx = txRaw as unknown as typeof db;
    const table = protectionTableName('ipo_details', '');
    const hold = (await lockAndReadFieldHolds(tx as never, [id], table)).get(id);
    if (!hold || hold.hidden || hold.writeBlocked || hold.protectedFields.has('exchanges')) return 'HELD';
    const read = await tx.execute(sql`
      SELECT i.segment::text AS segment, i.listing_exchanges AS listing, d.exchanges AS details,
             (SELECT f.source::text FROM field_sources f WHERE f.ipo_id = i.id AND f.table_name = 'ipo_details'
                AND f.row_key = '' AND f.field_name = 'exchanges') AS "detailsSource"
        FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id WHERE i.id = ${id}::uuid FOR UPDATE OF d`);
    const row = (read as unknown as { rows: DetailsExchangesRow[] }).rows[0];
    const decision = row ? decideDetailsExchanges(row) : null;
    if (decision?.action !== 'SET') return 'UNCHANGED';
    await tx.update(schema.ipoDetails).set({ exchanges: decision.value, updatedAt: sql`now()` })
      .where(eq(schema.ipoDetails.ipoId, id));
    // The retired source (a document that claimed two boards for an SME issue) no longer describes the value.
    await tx.execute(sql`
      DELETE FROM field_sources WHERE ipo_id = ${id}::uuid AND table_name = 'ipo_details' AND row_key = '' AND field_name = 'exchanges'`);
    return 'WRITTEN';
  });
}
