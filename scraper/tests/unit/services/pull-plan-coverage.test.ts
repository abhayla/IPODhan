import { describe, it, expect } from 'vitest';
import { generateFieldPlan } from '../../../src/services/field-plan-generator.js';
import { loadFieldManifest } from '../../../src/config/field-manifest-loader.js';
import { expectedPlanKeys, judgePlanCoverage } from '../../../../scripts/lib/pull-plan-coverage-checks.mjs';

const manifest = loadFieldManifest();
const generated = (ipo: { segment: string; listingExchanges: string[]; offeringType: string; status: string }) =>
  generateFieldPlan({ id: 'x', ...ipo }, manifest).map((r) => `${r.tableName}.${r.fieldName}`).sort();

const TYPES = [
  { segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'] },
  { segment: 'SME', listingExchanges: ['NSE'] },
  { segment: 'SME', listingExchanges: ['BSE'] },
];
const OFFERINGS = ['IPO', 'FPO', 'RIGHTS', 'OFS', 'NCD', 'BUYBACK', 'REIT', 'INVIT'];
const STATUSES = ['UPCOMING', 'OPEN', 'CLOSED', 'LISTED'];

describe('pull_plan coverage expectation', () => {
  it('matches the planner for every type, offering and status', () => {
    for (const t of TYPES)
      for (const offeringType of OFFERINGS)
        for (const status of STATUSES) {
          const ipo = { ...t, offeringType, status };
          expect(expectedPlanKeys(ipo, manifest).sort(), JSON.stringify(ipo)).toEqual(generated(ipo));
        }
  });

  const live = { slug: 'a', segment: 'SME', listingExchanges: ['BSE'], offeringType: 'IPO', status: 'UPCOMING' };

  it('does not report fields the planner deliberately leaves out (OD-311)', () => {
    expect(judgePlanCoverage([{ ...live, planKeys: generated(live) }], manifest)).toEqual([]);
  });

  it('names a missing field even when a kept settled row keeps the count up', () => {
    const [dropped, ...rest] = generated(live);
    const [result] = judgePlanCoverage([{ ...live, planKeys: [...rest, 'ipo_details.isin'] }], manifest);
    expect(result).toMatchObject({ slug: 'a', missing: [dropped] });
    expect(result.expected).toBe(rest.length + 1);
  });

  it('reports every field for an IPO with no plan rows', () => {
    const [result] = judgePlanCoverage([{ ...live, planKeys: [] }], manifest);
    expect(result.missing.length).toBe(generated(live).length);
  });
});
