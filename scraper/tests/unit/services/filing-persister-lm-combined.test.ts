/**
 * E-lm-combined-track-record (D88): the combined figure of several lead managers is stored on
 * `ipo_details`, only while its switch is on and only when the IPO holds two or more lead managers.
 */
import { describe, expect, it } from 'vitest';
import { combinedRecordFromExtraction, type CombinedRecordInput } from '../../../src/services/filing-lm-combined';

const HELD = ['IIFL Capital Services Limited', 'Axis Capital Limited'];
const CELL = { issues: 23, closedBelow: 8, period: 'in the past three years', quote: 'have handled 23 public issues, out of which 8 closed below' };

const input = (over: Partial<CombinedRecordInput> = {}, value: unknown = CELL): CombinedRecordInput => ({
  fields: { brlm_combined_record: { value, page: 2, check: { name: 'x', passed: true } } },
  docType: 'PRICE_BAND_AD',
  heldLeadManagers: HELD,
  enabled: true,
  today: '2026-12-24',
  ...over,
});

describe('combinedRecordFromExtraction', () => {
  it('keeps the figure, period, quote and the 1-based page', () => {
    expect(combinedRecordFromExtraction(input()).record).toEqual({ ...CELL, page: 3 });
  });

  it('writes nothing while the switch is off', () => {
    expect(combinedRecordFromExtraction(input({ enabled: false })).record).toBeNull();
  });

  it('writes nothing when the IPO holds fewer than two lead managers', () => {
    expect(combinedRecordFromExtraction(input({ heldLeadManagers: [HELD[0]] })).record).toBeNull();
    expect(combinedRecordFromExtraction(input({ heldLeadManagers: null })).record).toBeNull();
  });

  it('writes nothing when the advert names a lead manager the IPO does not hold', () => {
    const fields = { ...input().fields, lead_managers: { value: ['Other Capital Limited', HELD[1]], page: 0, check: { name: 'x', passed: true } } };
    expect(combinedRecordFromExtraction(input({ fields })).record).toBeNull();
  });

  it('refuses a closed-below count above the total', () => {
    const out = combinedRecordFromExtraction(input({}, { ...CELL, closedBelow: 30 }));
    expect(out.record).toBeNull();
    expect(out.refused).toHaveLength(1);
  });
});
