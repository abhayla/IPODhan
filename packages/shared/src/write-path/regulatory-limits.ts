// D37: regulatory limits are dated rows read from the regulatory_limits table, never constants in
// code. Only a verified row may REJECT; an unverified row only FLAGs.
// Rule keys and value shapes seeded by web/drizzle/migrations/*write_path_tables.sql (#1897).
// field-rules.test.ts builds its limits from that seed, so a key renamed in one place fails there.
export const LIMIT_KEYS = {
  bidPeriod: 'bid_period_working_days', // {min, max}
  listingTimeline: 'listing_timeline', // {listing_t_plus_working_days}
  priceBandCapMax: 'price_band_cap_max_pct_of_floor', // {max_pct}
  priceBandCapMin: 'price_band_cap_min_pct_of_floor', // {min_pct}
  minApplication: 'min_application', // MAINBOARD {min_value_inr, max_value_inr}; SME {min_lots?, value_above_inr}
  priceNotBelowFace: 'price_not_below_face_value', // {floor_gte_face_value}
  ofsMaxShare: 'ofs_max_share', // SME {max_pct_of_issue}
} as const;

export interface RegulatoryLimitRow {
  ruleKey: string;
  segment: 'ALL' | 'MAINBOARD' | 'SME';
  value: Record<string, number | boolean | string>;
  effectiveFrom: string | null; // null = in force in the text read, start date not verified
  effectiveTo: string | null; // exclusive
  verified: boolean;
  source: string;
}

// The row in force on `onDate` for this rule: the exact segment wins over ALL, the latest start wins.
export function activeLimit(
  rows: readonly RegulatoryLimitRow[],
  ruleKey: string,
  segment: 'MAINBOARD' | 'SME' | null,
  onDate: string | null,
): RegulatoryLimitRow | null {
  const inForce = rows.filter(
    (r) =>
      r.ruleKey === ruleKey &&
      (r.segment === 'ALL' || r.segment === segment) &&
      (!r.effectiveFrom || (onDate !== null && r.effectiveFrom <= onDate)) &&
      (!r.effectiveTo || (onDate !== null && onDate < r.effectiveTo)),
  );
  inForce.sort((a, b) => Number(b.segment === segment) - Number(a.segment === segment) || (b.effectiveFrom ?? '').localeCompare(a.effectiveFrom ?? ''));
  return inForce[0] ?? null;
}
