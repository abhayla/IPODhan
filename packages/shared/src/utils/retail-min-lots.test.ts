import { describe, it, expect } from 'vitest';
import { retailMinLots } from './retail-min-lots';
import type { RegulatoryLimitRow } from '../write-path/regulatory-limits';

const row = (over: Partial<RegulatoryLimitRow>): RegulatoryLimitRow => ({
  ruleKey: 'min_application',
  segment: 'SME',
  value: { min_lots: 2, value_above_inr: 200000 },
  effectiveFrom: '2025-03-08',
  effectiveTo: null,
  verified: true,
  source: 'ICDR reg 267',
  ...over,
});
const old = row({ value: { value_above_inr: 100000 }, effectiveFrom: null, effectiveTo: '2025-03-08' });
const rows = [row({}), old];

describe('retailMinLots', () => {
  it('SME open after the rule date needs 2 lots', () => {
    expect(retailMinLots(rows, 'SME', '2026-12-17')).toBe(2);
  });
  it('SME before the rule date has no verified lot count: blank, not 1', () => {
    expect(retailMinLots(rows, 'SME', '2024-06-01')).toBeNull();
  });
  it('SME with no row in force is blank', () => {
    expect(retailMinLots([], 'SME', '2026-12-17')).toBeNull();
  });
  it('an unverified row never decides', () => {
    expect(retailMinLots([row({ verified: false })], 'SME', '2026-12-17')).toBeNull();
  });
  it('mainboard and unknown segment stay at 1 lot', () => {
    expect(retailMinLots(rows, 'MAINBOARD', '2026-12-17')).toBe(1);
    expect(retailMinLots(rows, null, '2026-12-17')).toBe(1);
  });
});
