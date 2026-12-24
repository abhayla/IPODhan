// Rows E-plan-remove-fields and E-plan-bse-sme-bid-facts: fields no page shows, copies, computed
// figures, after-listing figures on unlisted IPOs and BSE SME fields no source prints are not planned,
// and the rows already planned for them are retired at the next plant.
import { describe, it, expect, vi } from 'vitest';
import { generateFieldPlan, type PlanIpo } from '../../../src/services/field-plan-generator.js';
import { plantFieldPlanForIpo } from '../../../src/services/field-plan-planting.js';

const MAIN: PlanIpo = { id: 'a', segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'], status: 'OPEN' };
const SME_BSE: PlanIpo = { id: 'b', segment: 'SME', listingExchanges: ['BSE'], status: 'OPEN' };
const SME_NSE: PlanIpo = { id: 'c', segment: 'SME', listingExchanges: ['NSE'], status: 'OPEN' };

const planned = (ipo: PlanIpo) => new Set(generateFieldPlan(ipo).map((r) => `${r.tableName}.${r.fieldName}`));

const NEVER = [
  'ipo_details.min_investment',
  'ipo_details.lead_managers',
  'ipo_details.cut_off_price',
  'ipo_details.registrar_link',
  'financial_data.current_ratio',
  'financial_data.quick_ratio',
  'financial_data.inventory_turnover',
];
const WHEN_LISTED = ['ipo_details.isin', 'listing_performance.listing_price', 'listing_performance.current_price'];
const NOT_ON_BSE_SME = [
  'ipo_details.category_details',
  'ipo_details.max_retail_subscription',
  'ipo_details.employee_shares_offered',
  'ipo_details.employee_discount',
  'ipo_details.max_employee_subscription',
];

describe('fields that are not planned', () => {
  it('never plans computed, duplicate or unshown fields', () => {
    for (const ipo of [MAIN, SME_BSE, SME_NSE, { ...MAIN, status: 'LISTED' }]) {
      const keys = planned(ipo);
      expect(NEVER.filter((k) => keys.has(k))).toEqual([]);
    }
  });

  it('plans ISIN and listing prices only once the IPO is listed', () => {
    const before = planned(MAIN);
    expect(WHEN_LISTED.filter((k) => before.has(k))).toEqual([]);
    const after = planned({ ...MAIN, status: 'LISTED' });
    expect(WHEN_LISTED.filter((k) => !after.has(k))).toEqual([]);
  });

  it('does not ask a BSE SME issue for what neither BSE nor the document reader gives', () => {
    const bse = planned(SME_BSE);
    expect(NOT_ON_BSE_SME.filter((k) => bse.has(k))).toEqual([]);
    const nse = planned(SME_NSE);
    expect(NOT_ON_BSE_SME.filter((k) => !nse.has(k))).toEqual([]);
    expect(['ipo_details.sponsor_banks', 'ipo_details.tick_size', 'ipo_details.ipo_market_timings'].filter((k) => !bse.has(k))).toEqual([]);
  });

  it('retires the rows already planned for those fields when the IPO is planted again', async () => {
    const repo = {
      upsertGeneratedRows: vi.fn(async () => ({ inserted: 0 })),
      retireUnplannedRows: vi.fn(async () => ({ deleted: 3 })),
    };
    const result = await plantFieldPlanForIpo(SME_BSE, { fieldPlanRepository: repo });
    const [ipoId, keys] = repo.retireUnplannedRows.mock.calls[0] as unknown as [string, string[]];
    expect(ipoId).toBe('b');
    expect([...keys].sort()).toEqual([...NEVER, ...WHEN_LISTED, ...NOT_ON_BSE_SME].sort());
    expect(result.retired).toBe(3);
  });
});
