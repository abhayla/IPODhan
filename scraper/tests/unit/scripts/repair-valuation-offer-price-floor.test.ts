import { describe, it, expect } from 'vitest';
import { planFloorRepair, type ValuationRow } from '../../../scripts/repair-valuation-offer-price-floor';

const row = (slug: string, floor: string, cap: string, bandMin: number, bandMax: number): ValuationRow => ({
  id: slug,
  slug,
  priceFloor: floor,
  priceCap: cap,
  bandMin,
  bandMax,
});

describe('planFloorRepair', () => {
  const rows = [
    row('mehta', '240.00', '240.00', 225, 240),
    row('matangi', '172.00', '172.00', 163, 172),
    row('fixed-price', '84.00', '84.00', 84, 84),
    row('good-band', '93.00', '98.00', 93, 98),
  ];

  it('takes only a floor equal to the cap where the IPO has a band', () => {
    const { found, stop } = planFloorRepair(rows, ['matangi', 'mehta']);
    expect(found.map((r) => r.slug)).toEqual(['mehta', 'matangi']);
    expect(stop).toBeNull();
  });

  it('stops when the rows found are not the approved ones', () => {
    expect(planFloorRepair(rows, ['mehta']).stop).toContain('not the approved ones');
    expect(planFloorRepair(rows, ['mehta', 'matangi', 'other']).stop).toContain('not the approved ones');
    expect(planFloorRepair(rows, null).stop).toContain('--slugs');
  });
});
