// Invariant for scripts/assert-repair-held.mjs (A11b): the number of rows (any status) with exactly one stored fresh or OFS leg
// more than 0.5% below the whole issue, written by the filing persister with NO OCR mark (data_lineage->'ocr' IS NULL) from a
// source that is not NSE, BSE or ADMIN. Same predicate as the floor check d_lone_leg_below_total and belowTotalLeg().
// Module form: `export default async function(pool)` returning { count, details }.
const leg = (column, other, field) => `(d.${column} IS NOT NULL AND d.${other} IS NULL AND d.${column} < i.issue_size * 0.995
        AND EXISTS (SELECT 1 FROM field_sources fs WHERE fs.ipo_id = i.id AND fs.table_name = 'ipo_details' AND fs.row_key = ''
                      AND fs.field_name = '${field}' AND fs.updated_by = 'FILING_PERSISTER'
                      AND fs.source::text NOT IN ('NSE', 'BSE', 'ADMIN') AND fs.data_lineage->'ocr' IS NULL))`;

export default async function loneLegBelowTotalInvariant(pool) {
  const { rows } = await pool.query(
    `SELECT i.slug FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id
      WHERE i.issue_size IS NOT NULL AND i.issue_size > 0
        AND (${leg('fresh_issue', 'ofs_issue', 'freshIssue')} OR ${leg('ofs_issue', 'fresh_issue', 'ofsIssue')})
      ORDER BY i.slug`
  );
  return { count: rows.length, details: rows.map((r) => r.slug) };
}
