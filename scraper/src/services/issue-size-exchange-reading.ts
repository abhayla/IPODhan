/**
 * OD-261 (amends OD-237). The issue size is normally CHITTORGARH-owned on a new IPO, and the NSE/BSE figure for the
 * same IPO is kept only in `data_conflicts`. This is the stored witness list of `ipos.issueSize` plus that one
 * exchange reading, for the OD-237 guard. One fragment, both callers (live fill and repair).
 *
 * Only the LATEST reading taken BEFORE the issue opened (IST) counts. A later pre-open reading supersedes an earlier
 * one. From the open day the exchange figure is net of the anchor portion (prod 23 Dec 2026: Supreet 400 -> 280 cr),
 * so it is not an issue size. Open date blank = the issue has not opened, so the latest reading counts.
 *
 * Expects the outer query to alias `ipos` as `i`.
 */
import { sql } from 'drizzle-orm';

/** A function, so nothing runs `sql` at import (the index wiring tests mock drizzle-orm). */
export const issueSizeReadingsSql = () => sql`
  (COALESCE((SELECT f.witnesses FROM field_sources f WHERE f.ipo_id = i.id AND f.table_name = 'ipos'
       AND f.field_name = 'issueSize' AND f.row_key = '' LIMIT 1), '[]'::jsonb)
   || COALESCE((SELECT jsonb_build_array(jsonb_build_object('source', r.src, 'value', r.val))
       FROM data_conflicts c
       CROSS JOIN LATERAL (VALUES (c.source1::text, c.value1), (c.source2::text, c.value2)) AS r(src, val)
      WHERE c.ipo_id = i.id AND c.table_name = 'ipos' AND c.field_name = 'issueSize' AND c.row_key = ''
        AND r.src IN ('NSE', 'BSE')
        AND (i.open_date IS NULL OR c.detected_at < i.open_date::timestamp - interval '330 minutes')
      ORDER BY c.detected_at DESC LIMIT 1), '[]'::jsonb))`;
