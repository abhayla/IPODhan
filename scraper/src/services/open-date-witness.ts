// OD-211: the one test for "nobody credible stated this open date", shared by the page-link plan and the stored-link judge.
import { sql } from 'drizzle-orm';
import { CREDIBLE_SOURCES } from './timetable-dates-report82-catch-up.js';

/** OD-211: no BSE, NSE or document row or witness for this IPO's open date (the same sources the dates step trusts). */
export function openDateUnwitnessedSql(ipoId: ReturnType<typeof sql>) {
  const list = sql.join(CREDIBLE_SOURCES.map((c) => sql`${c}`), sql`, `);
  return sql`NOT EXISTS (SELECT 1 FROM field_sources f WHERE f.ipo_id = ${ipoId} AND f.table_name = 'ipos' AND f.field_name = 'openDate' AND f.row_key = ''
      AND (f.source::text IN (${list}) OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f.witnesses::jsonb) = 'array' THEN f.witnesses::jsonb ELSE '[]'::jsonb END) w WHERE w->>'source' IN (${list}))))`;
}

