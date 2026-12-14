// Invariant for scripts/assert-repair-held.mjs (A16 PR 2): the number of CLOSED or LISTED rows with a stored fresh or
// OFS leg larger than the whole issue (issue_size x 1.005), the rule of the live gate (fresh-ofs-arithmetic.ts).
// Module form: `export default async function(pool)` returning { count, details }.
export default async function loneLegExceedsTotalInvariant(pool) {
  const { rows } = await pool.query(
    `SELECT i.slug FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id
      WHERE i.status IN ('CLOSED', 'LISTED') AND i.issue_size IS NOT NULL AND i.issue_size > 0
        AND (d.fresh_issue > i.issue_size * 1.005 OR d.ofs_issue > i.issue_size * 1.005)
      ORDER BY i.slug`
  );
  return { count: rows.length, details: rows.map((r) => r.slug) };
}
