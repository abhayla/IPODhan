import { describe, expect, it } from 'vitest';
import { withPromoterHoldingBasis } from '@/lib/ipo-detail/promoter-holding-basis';

const stored = { eps: '27.16', promoterHoldingPreIssue: '28.79', promoterHoldingPostIssue: '16.94' };

describe('promoter holding is shown only as promoter and promoter group', () => {
  it('blanks a document figure with no stated basis (Integris, stored from one promoter row)', () => {
    const out = withPromoterHoldingBasis(stored, [
      { fieldName: 'promoterHoldingPreIssue', source: 'DRHP', dataLineage: { method: 'FILING' } },
    ]);
    expect(out).toMatchObject({ eps: '27.16', promoterHoldingPreIssue: null, promoterHoldingPostIssue: null });
  });

  it('keeps a figure read with the basis, from Chittorgarh or from an admin', () => {
    const out = withPromoterHoldingBasis(stored, [
      { fieldName: 'promoterHoldingPreIssue', source: 'DRHP', dataLineage: { basis: 'PROMOTER_AND_GROUP' } },
      { fieldName: 'promoterHoldingPostIssue', source: 'CHITTORGARH' },
    ]);
    expect(out).toMatchObject({ promoterHoldingPreIssue: '28.79', promoterHoldingPostIssue: '16.94' });
  });
});
