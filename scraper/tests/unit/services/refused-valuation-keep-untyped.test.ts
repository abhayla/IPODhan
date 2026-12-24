// E-refusal-clear-warnings (R-PR2166 W6, W11): a refusal that names no document type.
import { describe, it, expect } from 'vitest';
import { valuationKeepReason } from '../../../src/services/refused-valuation-clear.js';

type Args = Parameters<typeof valuationKeepReason>[0];
const keep = (over: Partial<Args>) =>
  valuationKeepReason({ stored: '18.5', refused: 18.5, docType: '', documentId: null, supporters: [], provenance: undefined, ...over });

describe('refused valuation figure, refusing claim with no document type', () => {
  it('W11: keeps an equal figure that a non-draft document printed', () => {
    for (const docType of ['RHP', 'PRICE_BAND_AD', 'CORRIGENDUM', 'PROSPECTUS']) {
      expect(keep({ supporters: [{ documentId: 'd2', docType }] }), docType).toBe('a later document printed it');
    }
  });

  it('W11: keeps an equal figure whose only record names a later document', () => {
    const provenance = { source: 'DRHP', data_lineage: { docType: 'PROSPECTUS', documentId: 'd4' } };
    expect(keep({ provenance })).toBe('a later document printed it');
  });

  it('W6: keeps a different figure that only a draft printed', () => {
    const supporters = [{ documentId: 'd1', docType: 'DRHP' }];
    expect(keep({ refused: 99, supporters })).toBe('the refusal names no document type');
  });

  it('W6: keeps a different figure that only the record says a draft wrote', () => {
    const provenance = { source: 'DRHP', data_lineage: { docType: 'DRHP', documentId: 'd1' } };
    expect(keep({ refused: 99, provenance })).toBe('the refusal names no document type');
  });

  it('still clears the refused figure itself when no later document stands behind it', () => {
    expect(keep({})).toBeNull();
    expect(keep({ supporters: [{ documentId: 'd1', docType: 'DRHP' }] })).toBeNull();
  });

  it('leaves a typed refusal as it was', () => {
    const supporters = [{ documentId: 'd1', docType: 'DRHP' }];
    expect(keep({ docType: 'RHP', documentId: 'd2', refused: 99, supporters })).toBeNull();
  });
});
