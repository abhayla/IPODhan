import { describe, it, expect } from 'vitest';
import { filingEvidence } from '../../../src/services/filing-field-evidence.js';
import { evaluateWrite } from '@ipodhan/shared/write-path';

const extraction = {
  fields: {
    lot_size: { value: 50, page: 2, check: { passed: true } },
    face_value: { value: 10, page: 7 },
  },
  page_texts: [
    [2, 'Cover\nBid lot: 50 Equity Shares and in multiples of 50\nOther'],
    [7, 'Unrelated text'],
  ] as Array<[number, string | null]>,
};

describe('filingEvidence', () => {
  it('quotes the line that prints the value and gives the printed page (zero-based index + 1)', () => {
    const ev = filingEvidence(extraction, { lotSize: 50 });
    expect(ev.lotSize?.page).toBe(3);
    expect(ev.lotSize?.quote).toContain('50 Equity Shares');
  });

  it('gives no evidence when no line prints the value, so the gate still counts it', () => {
    expect(filingEvidence(extraction, { faceValue: 10 }).faceValue).toBeUndefined();
  });

  it('turns a STATED_QUOTE_MISSING write into a clean one for the DRHP door', () => {
    const fields = { lotSize: 50 };
    expect(evaluateWrite({ door: 'd', source: 'DRHP', fields }).wouldRefuse).toBe(true);
    const evidence = filingEvidence(extraction, fields);
    expect(evaluateWrite({ door: 'd', source: 'DRHP', fields, evidence }).wouldRefuse).toBe(false);
  });
});
