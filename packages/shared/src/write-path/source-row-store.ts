import { sql } from 'drizzle-orm';
import type { SourceRowInput } from './source-row';
import type { AdminClaimDb } from './admin-claim';

// Saves one validated source row. One row per (IPO, type, link): a re-run replaces the earlier answer
// (latest answer only, D8). Callers validate with checkSourceRow first; this only stores.
export async function saveSourceRow(db: AdminClaimDb, row: SourceRowInput): Promise<void> {
  await db.execute(sql`
    INSERT INTO ipo_source_rows (ipo_id, source_type, link, published_date, date_unknown, fingerprint, cover_cin, read_at, read_status, fields)
    VALUES (${row.ipoId}, ${row.sourceType}, ${row.link}, ${row.publishedDate ?? null}, ${row.dateUnknown === true}, ${row.fingerprint ?? null}, ${row.coverCin ?? null}, ${row.readAt}, 'OK', ${JSON.stringify(row.fields)}::jsonb)
    ON CONFLICT ON CONSTRAINT unique_ipo_source_row DO UPDATE SET
      fields = EXCLUDED.fields, read_at = EXCLUDED.read_at, published_date = EXCLUDED.published_date,
      date_unknown = EXCLUDED.date_unknown, updated_at = now()
  `);
}
