// PULL-PLAN expectation: which plan rows an IPO should hold, by identity.
//
// The planner (packages/shared/src/services/field-plan-generator.ts) leaves some fields out on
// purpose (OD-311). The floor is plain .mjs and cannot import that TypeScript, so the rule is
// mirrored here; scraper/tests/unit/services/pull-plan-coverage.test.ts fails if the two differ.
//
// Compared as key sets, never as counts: a SUPPLIED row kept for a field no longer planned would
// otherwise hide a missing one.

const NEVER_PLANNED = [
  'ipo_details.min_investment',
  'ipo_details.lead_managers',
  'ipo_details.cut_off_price',
  'ipo_details.registrar_link',
  'financial_data.current_ratio',
  'financial_data.quick_ratio',
  'financial_data.inventory_turnover',
];
const PLANNED_ONLY_WHEN_LISTED = [
  'ipo_details.isin',
  'listing_performance.listing_price',
  'listing_performance.current_price',
];
const NOT_PLANNED_FOR_SME_BSE = [
  'ipo_details.category_details',
  'ipo_details.max_retail_subscription',
  'ipo_details.employee_shares_offered',
  'ipo_details.employee_discount',
  'ipo_details.max_employee_subscription',
];

function typeKey({ segment, listingExchanges }) {
  if (segment !== 'SME') return 'MAINBOARD';
  return (listingExchanges ?? []).includes('NSE') ? 'SME_NSE' : 'SME_BSE';
}

export function expectedPlanKeys(ipo, manifest) {
  const type = typeKey(ipo);
  const unplanned = new Set([
    ...NEVER_PLANNED,
    ...(ipo.status != null && ipo.status !== 'LISTED' ? PLANNED_ONLY_WHEN_LISTED : []),
    ...(type === 'SME_BSE' ? NOT_PLANNED_FOR_SME_BSE : []),
  ]);
  return Object.entries(manifest.fields)
    .filter(([key, entry]) =>
      !unplanned.has(key) &&
      (entry.rank[type]?.length ?? 0) > 0 &&
      !(ipo.offeringType != null && (entry.na ?? []).includes(ipo.offeringType)))
    .map(([key]) => key);
}

/** One entry per IPO that lacks at least one expected row. `planKeys` = its stored `table.field` keys. */
export function judgePlanCoverage(ipos, manifest) {
  const short = [];
  for (const ipo of ipos) {
    const expected = expectedPlanKeys(ipo, manifest);
    const have = new Set(ipo.planKeys ?? []);
    const missing = expected.filter((key) => !have.has(key));
    if (missing.length > 0) {
      short.push({ slug: ipo.slug, offeringType: ipo.offeringType, expected: expected.length, missing });
    }
  }
  return short;
}
