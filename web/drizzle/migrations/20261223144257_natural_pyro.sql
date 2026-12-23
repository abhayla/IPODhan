ALTER TABLE "financial_data" ADD COLUMN "kpi_periods" jsonb;--> statement-breakpoint
-- OD-102 + OD-285: figures an admin already saved are final. Stamp them so the read gate keeps showing them.
UPDATE "financial_data" f SET "kpi_periods" = a.stamps
FROM (
  SELECT s.ipo_id, jsonb_object_agg(s.field_name, jsonb_build_object('fy', NULL, 'v', CASE s.field_name
    WHEN 'roe' THEN d.roe WHEN 'ronw' THEN d.ronw WHEN 'preIpoEps' THEN d.pre_ipo_eps
    WHEN 'postIpoEps' THEN d.post_ipo_eps WHEN 'eps' THEN d.eps ELSE d.pe_ratio END)) AS stamps
  FROM "field_sources" s JOIN "financial_data" d ON d.ipo_id = s.ipo_id
  WHERE s.table_name = 'financial_data' AND s.source::text = 'ADMIN'
    AND s.field_name IN ('roe', 'ronw', 'preIpoEps', 'postIpoEps', 'eps', 'peRatio')
  GROUP BY s.ipo_id
) a
WHERE f.ipo_id = a.ipo_id;
