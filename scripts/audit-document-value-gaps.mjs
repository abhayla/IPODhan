#!/usr/bin/env node
/**
 * Nightly list of live IPOs (upcoming, open, closed) with a value refused, missed or unread in their documents,
 * or differing from the second-site cross-check (mismatch, newer_missing, unwitnessed).
 * Read-only and report-only: exit 0 with the list, exit 2 when it could not be read.
 * Usage: DATABASE_URL=... node scripts/audit-document-value-gaps.mjs
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import dotenv from 'dotenv';
import { tsImport } from 'tsx/esm/api';
import { createUtcPool } from './lib/pg-utc.mjs';
import { classifyGaps, formatGaps, rereadGaps, useScraperSwitches } from './lib/document-value-gaps.mjs';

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
    `SELECT i.slug, i.status, s.fiscal_year, s.basis, s.revenue, s.ebitda, s.pat, s.eps_basic
       FROM ipos i LEFT JOIN financial_statements s ON s.ipo_id = i.id
      WHERE ${LIVE}
        AND EXISTS (SELECT 1 FROM documents d WHERE d.ipo_id = i.id AND d.is_active
                       AND d.type IN ('RHP', 'PROSPECTUS') AND d.extraction_status = 'COMPLETED')
      ORDER BY i.slug, s.fiscal_year, s.basis`
  );
  const tables = await pool.query(
    `SELECT i.slug, i.status,
            (SELECT count(*) FROM peer_companies p WHERE p.ipo_id = i.id) AS peers,
            (SELECT count(*) FROM ipo_risk_factors r WHERE r.ipo_id = i.id) AS risks,
            (SELECT count(*) FROM promoters m WHERE m.ipo_id = i.id) AS promoters
       FROM ipos i
      WHERE ${LIVE}
        AND EXISTS (SELECT 1 FROM documents d WHERE d.ipo_id = i.id AND d.is_active
                       AND d.type IN ('RHP', 'PROSPECTUS') AND d.extraction_status = 'COMPLETED')
      ORDER BY i.slug`
  );
  // Current IPOs here also include the recently listed (30 days), whose pages hide unconfirmed figures.
  const finals = await pool.query(
    `SELECT i.slug, i.status::text AS status, i.id::text AS ipo_id, d.type::text AS doc_type, d.sha256, d.extraction_error,
            i.close_date::text AS close_date,
            s.extractor_version AS version, s.read_switches AS switches
       FROM documents d JOIN ipos i ON i.id = d.ipo_id
       LEFT JOIN LATERAL (SELECT f.extractor_version, f.read_switches FROM document_fetch_state f
                           WHERE f.document_id = d.id OR (f.ipo_id = d.ipo_id AND f.doc_type::text = d.type::text)
                           ORDER BY (f.ipo_id = d.ipo_id AND f.doc_type::text = d.type::text) DESC LIMIT 1) s ON true
      WHERE d.type IN ('RHP', 'PROSPECTUS') AND d.extraction_status = 'COMPLETED' AND d.sha256 IS NOT NULL AND d.is_active IS NOT FALSE
        AND i.offering_type = 'IPO' AND i.hidden_at IS NULL
        AND (i.status IN ('UPCOMING', 'OPEN') OR (i.status IN ('CLOSED', 'LISTED') AND COALESCE(i.listing_date, i.close_date) >= now() - interval '30 days'))
      ORDER BY i.slug, d.type`
  );
  // A switch turned on forces a re-read, so the list must see the values the scraper runs with.
  const scraperEnv = new URL('../scraper/.env', import.meta.url);
  if (existsSync(scraperEnv)) useScraperSwitches(process.env, dotenv.parse(readFileSync(scraperEnv)));
  else {
    console.error('audit-document-value-gaps: no scraper/.env, switch values may differ from the scraper');
    process.env.DEPLOY_SLOT ||= process.env.SLOT;
  }
  const { needsReread } = await tsImport('../scraper/src/services/reread-pending.ts', import.meta.url);
  const { inRereadWindow } = await tsImport('../scraper/src/services/reread-window.ts', import.meta.url);
  const inWindow = (r) => inRereadWindow({ status: r.status, closeDate: r.close_date }, new Date());
  // An unreadable folder only loses the file check, never the whole list.
  const holdsIpoFolders = (dir) => {
    try {
      return readdirSync(dir).some((name) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(name));
    } catch (err) {
      console.error(`audit-document-value-gaps: cannot read ${dir}: ${err.message}`);
      return false;
    }
  };
  const storeDir = [process.env.PROSPECTUS_STORE_DIR, `${process.env.ROOT}/shared/prospectus/${process.env.SLOT}`, `${process.env.ROOT}/shared/prospectus`, `${process.env.ROOT}/prospectus/${process.env.SLOT}`]
    .find((dir) => dir && existsSync(dir) && holdsIpoFolders(dir));
  const hasFile = (r) => {
    if (!storeDir) return null;
    try {
      return readdirSync(`${storeDir}/${r.ipo_id}`).includes(`${r.doc_type}-${r.sha256.slice(0, 8)}.pdf`);
    } catch (err) {
      return err.code === 'ENOENT' ? false : null;
    }
  };
  console.log(formatGaps([
    ...classifyGaps(failures.rows, unread.rows, figures.rows, tables.rows),
    ...rereadGaps(finals.rows, { needsReread, hasFile, inWindow }),
  ]));
} catch (err) {
  console.error(`audit-document-value-gaps: could not run: ${err?.message ?? String(err)}`);
  process.exitCode = 2;
} finally {
  await pool.end();
}
