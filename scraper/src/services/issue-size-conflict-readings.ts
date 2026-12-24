/**
 * OD-298: what the fresh/OFS guard needs to judge an open CRITICAL issue-size conflict. One home for both callers
 * (live fill and repair). Expects the outer query to alias `ipos` as `i`.
 *
 * "NSE states" = the stored size when NSE owns it, a supplied NSE witness, or NSE's latest reading taken before the
 * open day (from the open day its figure is net of the anchor portion, as BSE's is). "The final document states" = a
 * value read from an active RHP or prospectus. A draft never counts.
 */
import { sql } from 'drizzle-orm';

export const openIssueSizeConflictsSql = () => sql`
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('source1', c.source1::text, 'value1', c.value1,
                                                 'source2', c.source2::text, 'value2', c.value2)), '[]'::jsonb)
     FROM data_conflicts c
    WHERE c.ipo_id = i.id AND c.table_name = 'ipos' AND c.field_name = 'issueSize' AND c.row_key = ''
      AND c.severity = 'CRITICAL' AND c.resolved_at IS NULL)`;

export const statedIssueTotalsSql = () => sql`
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('source', t.src, 'value', t.val)), '[]'::jsonb) FROM (
     SELECT 'NSE' AS src, i.issue_size::text AS val FROM field_sources f
      WHERE f.ipo_id = i.id AND f.table_name = 'ipos' AND f.field_name = 'issueSize' AND f.row_key = '' AND f.source = 'NSE'
     UNION ALL
     SELECT 'NSE', w->>'value' FROM field_sources f CROSS JOIN LATERAL jsonb_array_elements(f.witnesses) AS w
      WHERE f.ipo_id = i.id AND f.table_name = 'ipos' AND f.field_name = 'issueSize' AND f.row_key = ''
        AND jsonb_typeof(f.witnesses) = 'array' AND w->>'source' = 'NSE' AND COALESCE(w->>'outcome', 'SUPPLIED') = 'SUPPLIED'
     UNION ALL
     (SELECT 'NSE', r.val FROM data_conflicts c
        CROSS JOIN LATERAL (VALUES (c.source1::text, c.value1), (c.source2::text, c.value2)) AS r(src, val)
       WHERE c.ipo_id = i.id AND c.table_name = 'ipos' AND c.field_name = 'issueSize' AND c.row_key = '' AND r.src = 'NSE'
         AND (i.open_date IS NULL OR c.detected_at < i.open_date::timestamp - interval '330 minutes')
       ORDER BY c.detected_at DESC LIMIT 1)
     UNION ALL
     SELECT 'FINAL_DOCUMENT', r.value FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
      WHERE d.ipo_id = i.id AND d.is_active IS NOT FALSE AND d.type::text IN ('RHP', 'PROSPECTUS')
        AND r.table_name = 'ipos' AND r.field_name = 'issueSize' AND r.row_key = ''
   ) AS t WHERE t.val IS NOT NULL)`;
