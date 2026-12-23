#!/usr/bin/env node
/**
 * Nightly list of live IPOs (upcoming, open, closed) with a value refused, missed or unread in their documents,
 * or differing from the second-site cross-check (mismatch, newer_missing, unwitnessed).
 * Read-only and report-only: exit 0 with the list, exit 2 when it could not be read.
 * Usage: DATABASE_URL=... node scripts/audit-document-value-gaps.mjs
 */
import { createUtcPool } from './lib/pg-utc.mjs';
import { classifyGaps, formatGaps } from './lib/document-value-gaps.mjs';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('audit-document-value-gaps: DATABASE_URL is required');
  process.exit(2);
}

const LIVE = `i.status IN ('UPCOMING', 'OPEN', 'CLOSED')`;
const pool = createUtcPool({ connectionString: url });
try {
  const failures = await pool.query(
    `SELECT DISTINCT ON (i.slug, f.table_name, f.field_name, f.row_key)
            i.slug, i.status, f.table_name, f.field_name, f.rule_id, f.extracted_value, f.cause
       FROM field_extraction_failures f JOIN ipos i ON i.id = f.ipo_id
      WHERE ${LIVE} AND f.resolved_at IS NULL
      ORDER BY i.slug, f.table_name, f.field_name, f.row_key, f.occurred_at DESC`
  );
  const unread = await pool.query(
    `SELECT i.slug, i.status, d.type AS doc_type, d.extraction_status
       FROM documents d JOIN ipos i ON i.id = d.ipo_id
      WHERE ${LIVE} AND d.is_active AND d.extraction_status IN ('FAILED', 'MANUAL_REVIEW')
      ORDER BY i.slug, d.type`
  );
  const figures = await pool.query(
    `SELECT i.slug, i.status, s.fiscal_year, s.basis, s.revenue, s.pat, s.eps_basic
       FROM ipos i LEFT JOIN financial_statements s ON s.ipo_id = i.id
      WHERE ${LIVE}
        AND EXISTS (SELECT 1 FROM documents d WHERE d.ipo_id = i.id AND d.is_active
                       AND d.type IN ('RHP', 'PROSPECTUS') AND d.extraction_status = 'COMPLETED')
      ORDER BY i.slug, s.fiscal_year, s.basis`
  );
  console.log(formatGaps(classifyGaps(failures.rows, unread.rows, figures.rows)));
} catch (err) {
  console.error(`audit-document-value-gaps: could not run: ${err?.message ?? String(err)}`);
  process.exitCode = 2;
} finally {
  await pool.end();
}
