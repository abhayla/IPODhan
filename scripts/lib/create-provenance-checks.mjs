// #1196 (OD-88: every column a write sets carries its field_sources row): the ONE definition of
// "which ipos columns a create sources" and the pure decision "which of a row's set columns have no
// provenance". Shared by the nightly check (audit-detection-floor.mjs `u_create_column_without_provenance`)
// and the repair tool (scraper/scripts/repair-create-provenance-1196.ts) so they cannot drift apart.
//
// The list is the scalar ipos columns the field-priority matrix governs plus offeringType (which the
// create door tracks but the matrix does not rank). List-valued columns (leadManagers, listingExchanges,
// registrar) and writer-stamped bookkeeping (id, slug, createdAt, updatedAt, lastScrapedAt) are not
// sourced here.

/** @type {ReadonlyArray<{column: string, field: string, positiveOnly?: boolean}>} */
export const CREATE_PROVENANCE_COLUMNS = Object.freeze([
  { column: 'company_name', field: 'companyName' },
  { column: 'offering_type', field: 'offeringType' },
  { column: 'segment', field: 'segment' },
  { column: 'status', field: 'status' },
  { column: 'sector', field: 'sector' },
  { column: 'company_description', field: 'companyDescription' },
  { column: 'issue_size', field: 'issueSize', positiveOnly: true },
  { column: 'face_value', field: 'faceValue' },
  { column: 'price_range_min', field: 'priceRangeMin' },
  { column: 'price_range_max', field: 'priceRangeMax' },
  { column: 'lot_size', field: 'lotSize' },
  { column: 'open_date', field: 'openDate' },
  { column: 'close_date', field: 'closeDate' },
  { column: 'allotment_date', field: 'allotmentDate' },
  { column: 'listing_date', field: 'listingDate' },
  { column: 'isin', field: 'isin' },
  { column: 'symbol', field: 'symbol' },
  { column: 'cin', field: 'cin' },
]);

/**
 * Rows created before the create door tracked provenance everywhere (#1196; production served that code from
 * its 13 Dec 2026 21:20 IST release = 15:50 UTC) are a documented legacy class, not backfilled (owner decision
 * 16 Dec 2026, tracker E-fl-prov: a backfill would credit a source for values later writers set untracked, and
 * the catch-up jobs treat a value with no provenance row as "keep for review"). Naive UTC timestamp.
 */
export const CREATE_PROVENANCE_LEGACY_CUTOFF_UTC = '2026-12-13 16:00:00';

/** Production ceilings of that legacy class (floor run 49734867442, 16 Dec 2026). Growth means a later untracked write. */
export const CREATE_PROVENANCE_LEGACY_CEILING = Object.freeze({ database: 'ipodhan', ipoCount: 113, columnCount: 438 });

/**
 * Pure verdict on the legacy class: on production it may only shrink or stay; any growth FAILS (an old row
 * gained a value with no provenance row after the cutoff). Elsewhere it is reported only.
 * @param {{ipoCount: number, columnCount: number}} legacy result of evaluateUnprovenancedColumns on legacy rows
 * @param {string|null} database current_database()
 */
export function evaluateLegacyCeiling(legacy, database, ceiling = CREATE_PROVENANCE_LEGACY_CEILING) {
  if (database !== ceiling.database) return { status: 'PASS', grew: false, note: `not judged on database ${database}` };
  const grew = legacy.ipoCount > ceiling.ipoCount || legacy.columnCount > ceiling.columnCount;
  return {
    status: grew ? 'FAIL' : 'PASS',
    grew,
    note: grew
      ? `legacy class GREW past its ceiling (${ceiling.ipoCount} rows / ${ceiling.columnCount} columns): an old row gained an unsourced value`
      : `within ceiling ${ceiling.ipoCount} rows / ${ceiling.columnCount} columns`,
  };
}

/**
 * SQL listing one row per (ipo, column) that holds a value and has no field_sources row
 * (table_name 'ipos', row_key ''). Every status, segment and offering type: the class is "every
 * ipos row", not a subset. Column names come from the constant list above, never from input.
 * @param {{createdOnOrAfter?: string, createdBefore?: string}} [opts] optional created_at bounds (naive UTC
 *   'YYYY-MM-DD HH:MM:SS'); no bounds = every row (the repair tool).
 */
export function buildUnprovenancedColumnsSql(opts = {}) {
  const bound = (v) => {
    if (v === undefined) return null;
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v)) throw new Error(`bad created_at bound: ${v}`);
    return v;
  };
  const after = bound(opts.createdOnOrAfter);
  const before = bound(opts.createdBefore);
  return CREATE_PROVENANCE_COLUMNS.map(
    (c) => `
      SELECT i.id, i.slug, i.status::text AS status, i.offering_type::text AS "offeringType", '${c.field}' AS "fieldName"
        FROM ipos i
       WHERE i.${c.column} IS NOT NULL
         ${c.positiveOnly ? `AND i.${c.column} > 0` : ''}
         ${after ? `AND i.created_at >= '${after}'` : ''}
         ${before ? `AND i.created_at < '${before}'` : ''}
         AND NOT EXISTS (
           SELECT 1 FROM field_sources fs
            WHERE fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.row_key = '' AND fs.field_name = '${c.field}'
         )`
  ).join('\n      UNION ALL\n');
}

/**
 * Pure verdict over the rows buildUnprovenancedColumnsSql returned.
 * @param {Array<{id: string, slug: string, status: string, offeringType: string, fieldName: string}>} rows
 * @param {number} [maxOffenders]
 */
export function evaluateUnprovenancedColumns(rows, maxOffenders = 10) {
  const byIpo = new Map();
  for (const r of rows) {
    const entry = byIpo.get(r.id) ?? { id: r.id, slug: r.slug, status: r.status, offeringType: r.offeringType, fields: [] };
    entry.fields.push(r.fieldName);
    byIpo.set(r.id, entry);
  }
  const offenders = [...byIpo.values()].sort((a, b) => String(a.slug).localeCompare(String(b.slug)));
  const lines = offenders.map((o) => `${o.slug} [${o.status}/${o.offeringType}] no provenance for: ${o.fields.sort().join(',')}`);
  return {
    status: offenders.length === 0 ? 'PASS' : 'FAIL',
    ipoCount: offenders.length,
    columnCount: rows.length,
    detail:
      offenders.length === 0
        ? 'every set sourced column on every ipos row carries a field_sources row'
        : `${offenders.length} ipos row(s), ${rows.length} column(s) with a value and no field_sources row: ` +
          lines.slice(0, maxOffenders).join('; ') +
          (lines.length > maxOffenders ? `; +${lines.length - maxOffenders} more` : ''),
    offenders,
  };
}
