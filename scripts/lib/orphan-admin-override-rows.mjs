// E-W10-orphan-admin-detect (warn W3 of PR 1909): an ADMIN source row filed for an admin override
// (link admin://admin-override-<table>-<column>) is live only while an ipo_field_overrides row
// for the same IPO and field says ADMIN_WINS and points at that row. Without one the ranking can
// still pick the row, so a stale admin value could reach readers.
// The two prefixes below are the same strings as ADMIN_LINK_PREFIX + ADMIN_OVERRIDE_TOOL_PREFIX in
// packages/shared/src/write-path/admin-claim.ts; scripts/tests/orphan-admin-override-rows.test.mjs keeps them equal.
export const ADMIN_OVERRIDE_LINK_PREFIX = 'admin://admin-override-';

export const ORPHAN_ADMIN_OVERRIDE_SQL = `SELECT r.id::text AS id, i.slug AS slug, i.company_name AS company_name, r.link AS link
  FROM ipo_source_rows r JOIN ipos i ON i.id = r.ipo_id
  WHERE r.source_type = 'ADMIN' AND r.link LIKE '${ADMIN_OVERRIDE_LINK_PREFIX}%'
    AND NOT EXISTS (
      SELECT 1 FROM ipo_field_overrides o
      WHERE o.ipo_id = r.ipo_id AND o.decision = 'ADMIN_WINS' AND o.admin_source_row_id = r.id
        AND r.link = '${ADMIN_OVERRIDE_LINK_PREFIX}' || o.table_name || '-' || o.field_name)
  ORDER BY i.slug, r.link`;

export const TABLES_PRESENT_SQL = `SELECT to_regclass('public.ipo_source_rows') IS NOT NULL AS source_rows, to_regclass('public.ipo_field_overrides') IS NOT NULL AS overrides`;

/** Nightly verdict through `q(sql)` (returns rows). FAIL names every orphan row by IPO and link, never a bare count. */
export async function evaluateOrphanAdminOverrideRows(q) {
  const t = (await q(TABLES_PRESENT_SQL))[0] ?? {};
  if (!t.source_rows) return { status: 'PASS', rows: [], lines: [], note: 'ipo_source_rows is not migrated on this slot: no ADMIN override row can exist' };
  if (!t.overrides) {
    // The ADMIN rows are written by the override screen, which needs ipo_field_overrides; rows of that link with no table are all orphans.
    const rows = await q(`SELECT r.id::text AS id, i.slug AS slug, i.company_name AS company_name, r.link AS link
      FROM ipo_source_rows r JOIN ipos i ON i.id = r.ipo_id
      WHERE r.source_type = 'ADMIN' AND r.link LIKE '${ADMIN_OVERRIDE_LINK_PREFIX}%' ORDER BY i.slug, r.link`);
    return verdict(rows);
  }
  return verdict(await q(ORPHAN_ADMIN_OVERRIDE_SQL));
}

function verdict(rows) {
  const lines = rows.map((r) => `${r.slug} ${r.link} (row ${r.id})`);
  return { status: rows.length === 0 ? 'PASS' : 'FAIL', rows, lines };
}
