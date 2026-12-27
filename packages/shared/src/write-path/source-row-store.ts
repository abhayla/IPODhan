import { sql } from 'drizzle-orm';
import type { SourceRowInput } from './source-row';
import type { AdminClaimDb } from './admin-claim';

// Saves one source row, one per (IPO, type, link): latest answer only (D8). A later read that lacks a
// field keeps the earlier answer for it (D15: silence never blanks). A new answer replaces a field when it
// is STATED, NOT_PRINTED (the source withdrew it) or carries a value that failed its check. A different
// file at the same link is a different document, so its fields replace the whole block.
export async function saveSourceRow(
  db: AdminClaimDb,
  row: SourceRowInput,
  options: { readStatus?: 'OK' | 'PARTIAL' | 'FAILED'; keepExisting?: boolean } = {}
): Promise<void> {
  const status = options.readStatus ?? 'OK';
  // keepExisting: a LEGACY row is the value stored BEFORE the gate; a re-run must never replace it.
  const onConflict = options.keepExisting
    ? sql`DO NOTHING`
    : sql`DO UPDATE SET
      fields = CASE WHEN ipo_source_rows.fingerprint IS DISTINCT FROM EXCLUDED.fingerprint THEN EXCLUDED.fields
        ELSE ipo_source_rows.fields || COALESCE((
          SELECT jsonb_object_agg(n.key, n.value) FROM jsonb_each(EXCLUDED.fields) n
          WHERE n.value->>'status' IN ('STATED','NOT_PRINTED')
            OR COALESCE(n.value->'value', 'null'::jsonb) <> 'null'::jsonb
            OR NOT ipo_source_rows.fields ? n.key
        ), '{}'::jsonb) END,
      fingerprint = EXCLUDED.fingerprint, read_at = EXCLUDED.read_at, published_date = EXCLUDED.published_date,
      date_unknown = EXCLUDED.date_unknown, read_status = EXCLUDED.read_status, updated_at = now()`;
  await db.execute(sql`
    INSERT INTO ipo_source_rows (ipo_id, source_type, link, published_date, date_unknown, fingerprint, cover_cin, read_at, read_status, fields)
    VALUES (${row.ipoId}, ${row.sourceType}, ${row.link}, ${row.publishedDate ?? null}, ${row.dateUnknown === true}, ${row.fingerprint ?? null}, ${row.coverCin ?? null}, ${row.readAt}, ${status}, ${JSON.stringify(row.fields)}::jsonb)
    ON CONFLICT ON CONSTRAINT unique_ipo_source_row ${onConflict}
  `);
}
