import { describe, it, expect } from 'vitest';
import { withPromoterHoldingBasis } from '@/lib/ipo-detail/promoter-holding-basis';

const stored = { promoterHoldingPreIssue: '28.79', promoterHoldingPostIssue: '16.94' };
const row = (fieldName: string, dataLineage: unknown, source = 'DRHP') => ({ fieldName, source, dataLineage });
const mark = (verdict: string, value: string) => ({ holdingCheck: { verdict, value } });

describe('withPromoterHoldingBasis (OD-308)', () => {
  it('keeps a figure no comparison has judged yet, with or without a provenance row', () => {
    expect(withPromoterHoldingBasis(stored, [])).toEqual(stored);
    expect(withPromoterHoldingBasis(stored, [row('promoterHoldingPreIssue', mark('PENDING', '28.79'))])).toEqual(stored);
  });

  it('blanks a figure whose own comparison failed or never found a page', () => {
    const out = withPromoterHoldingBasis(stored, [
      row('promoterHoldingPreIssue', mark('DIFFERS', '28.79')),
      row('promoterHoldingPostIssue', mark('NO_PAGE', '16.94')),
    ]);
    expect(out).toEqual({ promoterHoldingPreIssue: null, promoterHoldingPostIssue: null });
  });

  it('does not apply a verdict to a newer value, a document-proven value or an admin value', () => {
    const newer = { ...stored, promoterHoldingPreIssue: '84.04' };
    expect(withPromoterHoldingBasis(newer, [row('promoterHoldingPreIssue', mark('DIFFERS', '28.79'))])).toEqual(newer);
    const proven = { basis: 'PROMOTER_AND_GROUP', ...mark('DIFFERS', '28.79') };
    expect(withPromoterHoldingBasis(stored, [row('promoterHoldingPreIssue', proven)])).toEqual(stored);
    expect(withPromoterHoldingBasis(stored, [row('promoterHoldingPreIssue', mark('DIFFERS', '28.79'), 'ADMIN')])).toEqual(stored);
  });
});
