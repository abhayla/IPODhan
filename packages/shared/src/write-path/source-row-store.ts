import { sql, type SQL } from 'drizzle-orm';
import type { SourceRowInput } from './source-row';
import type { AdminClaimDb } from './admin-claim';

// A stored cell that holds something a later, emptier read must not remove: a stated or withdrawn answer,
// or a refused value.
const HOLDS_ANSWER = (cell: SQL): SQL => sql`(COALESCE(${cell}->>'status' IN ('STATED','NOT_PRINTED'), false)
  OR COALESCE(${cell}->'value', 'null'::jsonb) <> 'null'::jsonb)`;

// Saves one source row, one per (IPO, type, link): latest answer only (D8). Every value carries the time it
// was read. A later read that does not find a value, or fails to read it, keeps the earlier value with its
// earlier time (D15: silence never blanks). A different file at the same link replaces the whole row; a read
// with no file hash proves no new file, so it merges and keeps the stored hash.
// Callers validate with checkSourceRow first; this only stores.
export async function saveSourceRow(
  db: AdminClaimDb,
  row: SourceRowInput,
  options: { readStatus?: 'OK' | 'PARTIAL' | 'FAILED'; keepExisting?: boolean } = {}
): Promise<void> {
  const status = options.readStatus ?? 'OK';
  const fields = Object.fromEntries(
    Object.entries(row.fields).map(([name, cell]) => [name, { ...cell, readAt: cell.readAt ?? row.readAt }])
  );
  const newFile = sql`(EXCLUDED.fingerprint IS NOT NULL AND ipo_source_rows.fingerprint IS DISTINCT FROM EXCLUDED.fingerprint)`;
  // keepExisting: a LEGACY row is the value stored BEFORE the gate; a re-run must never replace it.
  const onConflict = options.keepExisting
    ? sql`DO NOTHING`
    : sql`DO UPDATE SET
      fields = CASE WHEN ${newFile} THEN EXCLUDED.fields
        ELSE (
          -- A cell saved before read times existed was read when its row was.
          SELECT COALESCE(jsonb_object_agg(o.key, CASE WHEN o.value ? 'readAt' THEN o.value
            ELSE o.value || jsonb_build_object('readAt', to_char(ipo_source_rows.read_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END), '{}'::jsonb)
          FROM jsonb_each(ipo_source_rows.fields) o
        ) || (
          SELECT COALESCE(jsonb_object_agg(n.key, n.value), '{}'::jsonb) FROM jsonb_each(EXCLUDED.fields) n
          WHERE ${HOLDS_ANSWER(sql`n.value`)} OR NOT ${HOLDS_ANSWER(sql`ipo_source_rows.fields->n.key`)}
        ) END,
      fingerprint = COALESCE(EXCLUDED.fingerprint, ipo_source_rows.fingerprint),
      -- The cover CIN belongs to the file: a new file never inherits the old one's.
      cover_cin = CASE WHEN ${newFile} THEN EXCLUDED.cover_cin
        ELSE COALESCE(EXCLUDED.cover_cin, ipo_source_rows.cover_cin) END,
      read_at = EXCLUDED.read_at, published_date = EXCLUDED.published_date,
      date_unknown = EXCLUDED.date_unknown, read_status = EXCLUDED.read_status, updated_at = now()`;
  await db.execute(sql`
    INSERT INTO ipo_source_rows (ipo_id, source_type, link, published_date, date_unknown, fingerprint, cover_cin, read_at, read_status, fields)
    VALUES (${row.ipoId}, ${row.sourceType}, ${row.link}, ${row.publishedDate ?? null}, ${row.dateUnknown === true}, ${row.fingerprint ?? null}, ${row.coverCin ?? null}, ${row.readAt}, ${status}, ${JSON.stringify(fields)}::jsonb)
    ON CONFLICT ON CONSTRAINT unique_ipo_source_row ${onConflict}
  `);
}
