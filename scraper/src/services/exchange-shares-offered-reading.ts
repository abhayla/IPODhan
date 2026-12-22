/**
 * OD-261 (amends OD-237). WHAT THE READING IS: the NSE/BSE figure stored under `ipos.issueSize` in `data_conflicts`
 * is NOT the issue size. It is SHARES OFFERED x the LOWER price band (`computeBSEIssueSize`,
 * `computeNSEIssueSizeRupees`), and from the open day it also leaves out the anchor portion (prod 23 Dec 2026:
 * Supreet 400 -> 280 cr, Sagar Defence 3,409 -> 1,901 cr). It is used only as a second source's order of magnitude
 * for the OD-237 band, never as a size to store or show.
 *
 * WHY THE BAND IS SAFE: the figure can only be at or below the true size. A correct split against a figure that is too
 * small fails and stays blank. The guard also requires the split to fit the page's issue size, so a split cannot pass
 * on the exchange figure alone. Only readings taken BEFORE the open day (IST) are used: the anchor portion is not yet
 * taken out, so no anchor arithmetic is needed. The LATEST such reading counts; an older one is superseded. Open date
 * blank = not open yet.
 *
 * IF THE EXCHANGE READERS STOP CLAIMING issueSize FROM THIS FIGURE, this check loses its reading and every new IPO's
 * split goes blank again: keep recording shares offered x lower band somewhere and read it here.
 *
 * The reading carries the IPO's price band: a figure valued at the cap that equals the split total (0.5%) verifies it.
 *
 * One fragment, both callers (live fill and repair): the stored witness list of `ipos.issueSize` plus that one
 * reading. Expects the outer query to alias `ipos` as `i`.
 */
import { sql } from 'drizzle-orm';

/** A function, so nothing runs `sql` at import (the index wiring tests mock drizzle-orm). */
export const sharesOfferedReadingsSql = () => sql`
  (COALESCE((SELECT f.witnesses FROM field_sources f WHERE f.ipo_id = i.id AND f.table_name = 'ipos'
       AND f.field_name = 'issueSize' AND f.row_key = '' LIMIT 1), '[]'::jsonb)
   || COALESCE((SELECT jsonb_build_array(jsonb_build_object('source', r.src, 'value', r.val,
           'floor', i.price_range_min, 'cap', i.price_range_max))
       FROM data_conflicts c
       CROSS JOIN LATERAL (VALUES (c.source1::text, c.value1), (c.source2::text, c.value2)) AS r(src, val)
      WHERE c.ipo_id = i.id AND c.table_name = 'ipos' AND c.field_name = 'issueSize' AND c.row_key = ''
        AND r.src IN ('NSE', 'BSE')
        AND (i.open_date IS NULL OR c.detected_at < i.open_date::timestamp - interval '330 minutes')
      ORDER BY c.detected_at DESC LIMIT 1), '[]'::jsonb))`;
