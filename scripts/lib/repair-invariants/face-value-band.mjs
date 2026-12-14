// Invariant for scripts/assert-repair-held.mjs (defect-fix-contract item 5; row A25b): the number of visible IPO rows
// whose price floor, price cap and face value are one number. A face value is never an offer price, so each such row
// is a face value stored as the price band, the class repair-face-value-band-chittorgarh.ts repairs and the floor
// check d_band_equals_face_value reports. Same predicate as both: price_range_min = price_range_max = face_value,
// offering_type = 'IPO', hidden_at IS NULL. A real issue priced exactly at its face value also matches and is read
// by a person; the repair only writes where report 82 names a different price.
// Module form: `export default async function(pool)` returning { count, details }.
export const FACE_VALUE_BAND_SQL = `SELECT i.slug, i.status::text AS status, i.price_range_min AS "priceMin", i.face_value AS "faceValue"
    FROM ipos i
   WHERE i.price_range_min = i.price_range_max AND i.price_range_min = i.face_value
     AND i.offering_type = 'IPO' AND i.hidden_at IS NULL
   ORDER BY i.slug`;

export default async function faceValueBandInvariant(pool) {
  const { rows } = await pool.query(FACE_VALUE_BAND_SQL);
  return { count: rows.length, details: rows.map((r) => ({ slug: r.slug, status: r.status, priceMin: r.priceMin, faceValue: r.faceValue })) };
}
