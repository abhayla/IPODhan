/**
 * D52 / OD-262: Chittorgarh values stored in document-only columns must only ever go down.
 *
 * The rule is read from scraper/config/document-only-columns.json, the plain-data mirror of
 * scraper/src/services/document-only-fields.ts (a unit test fails when the two differ).
 */
const fold = (name) => String(name).replace(/_/g, '').toLowerCase();

export const CHITTORGARH_STORED_SQL = `SELECT table_name, field_name, count(*)::int AS n FROM field_sources
  WHERE source = 'CHITTORGARH' GROUP BY 1, 2`;

/**
 * `lowest` is the smallest count any earlier run saw (null on the first run). The count may never rise
 * above it, so one growth keeps failing until the values are gone rather than becoming the new normal.
 */
export function judgeDocumentOnlyChittorgarh(rows, rule, lowest) {
  const columns = new Set(rule.columns);
  const offenders = rows.filter((r) => rule.wholeTables.includes(r.table_name) || columns.has(`${r.table_name}.${fold(r.field_name)}`));
  const count = offenders.reduce((a, r) => a + Number(r.n), 0);
  const top = [...offenders]
    .sort((a, b) => Number(b.n) - Number(a.n))
    .slice(0, 5)
    .map((r) => `${r.table_name}.${r.field_name}=${r.n}`)
    .join(' ');
  const first = typeof lowest !== 'number';
  const grew = !first && count > lowest;
  return {
    status: grew ? 'FAIL' : 'PASS',
    count,
    lowest: first ? count : Math.min(lowest, count),
    detail: `${count} stored Chittorgarh value(s) in document-only columns; ${first ? 'baseline recorded' : `lowest seen ${lowest}`}${top ? ` (${top})` : ''}`,
  };
}
