import { describe, it, expect, vi } from 'vitest';
import { advertHoldingRange, hasAnyHolding, provenHolding, readHoldingProvenance, withPromoterHoldingBasis } from '@/lib/ipo-detail/promoter-holding-basis';

const stored = { promoterHoldingPreIssue: '28.79', promoterHoldingPostIssue: '16.94' };
const row = (fieldName: string, dataLineage: unknown, source = 'DRHP') => ({ fieldName, source, dataLineage });
const mark = (verdict: string, value: string) => ({ holdingCheck: { verdict, value } });

describe('withPromoterHoldingBasis (OD-308)', () => {
  const provenPost = row('promoterHoldingPostIssue', { basis: 'PROMOTER_AND_GROUP' });

  it('keeps a pre-issue figure no comparison has judged yet, with or without a provenance row', () => {
    expect(withPromoterHoldingBasis(stored, []).promoterHoldingPreIssue).toBe('28.79');
    expect(withPromoterHoldingBasis(stored, [row('promoterHoldingPreIssue', mark('PENDING', '28.79'))])?.promoterHoldingPreIssue).toBe('28.79');
  });

  it('shows a post-issue figure only with document proof or an admin value (OD-316)', () => {
    expect(withPromoterHoldingBasis(stored, [])?.promoterHoldingPostIssue).toBeNull();
    for (const [lineage, source] of [[mark('AGREES', '16.94'), 'CHITTORGARH'], [mark('PENDING', '16.94'), 'DRHP'], [null, 'RHP']] as const) {
      expect(withPromoterHoldingBasis(stored, [row('promoterHoldingPostIssue', lineage, source)])?.promoterHoldingPostIssue).toBeNull();
    }
    expect(withPromoterHoldingBasis(stored, [provenPost])).toEqual(stored);
    expect(withPromoterHoldingBasis(stored, [row('promoterHoldingPostIssue', null, 'ADMIN')])).toEqual(stored);
  });

  it('never shows a figure stored from a website, whatever its verdict', () => {
    const provenance = [row('promoterHoldingPreIssue', mark('AGREES', '28.79'), 'CHITTORGARH')];
    expect(withPromoterHoldingBasis(stored, provenance)!.promoterHoldingPreIssue).toBeNull();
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
    expect(withPromoterHoldingBasis(newer, [row('promoterHoldingPreIssue', mark('DIFFERS', '28.79')), provenPost])).toEqual(newer);
    const proven = { basis: 'PROMOTER_AND_GROUP', ...mark('DIFFERS', '28.79') };
    expect(withPromoterHoldingBasis(stored, [row('promoterHoldingPreIssue', proven), provenPost])).toEqual(stored);
    expect(withPromoterHoldingBasis(stored, [row('promoterHoldingPreIssue', mark('DIFFERS', '28.79'), 'ADMIN'), provenPost])).toEqual(stored);
  });

  it('blanks the holding and logs the cause when the source read fails', async () => {
    const log = vi.fn();
    const failure = new Error('read failed', { cause: new Error('connection refused') });
    const provenance = await readHoldingProvenance(async () => { throw failure; }, { slug: 'x' }, { error: log });
    expect(withPromoterHoldingBasis({ ...stored, revenue: '1' }, provenance)).toEqual({
      promoterHoldingPreIssue: null, promoterHoldingPostIssue: null, revenue: '1',
    });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'x', err: 'read failed', cause: 'connection refused' }),
      expect.stringContaining('holding')
    );
  });

  it('reports a column as proven only on the documents own total, never when unread', () => {
    expect(provenHolding([row('promoterHoldingPreIssue', { basis: 'PROMOTER_AND_GROUP' }), row('promoterHoldingPostIssue', mark('AGREES', '16.94'))]))
      .toEqual({ preIssueProven: true, postIssueProven: false });
    expect(provenHolding(null)).toEqual({ preIssueProven: false, postIssueProven: false });
  });
});

describe('hasAnyHolding', () => {
  it('keeps the card when only one of the two figures is printed, so a hidden post figure never hides the pre figure', () => {
    expect(hasAnyHolding({ promoterHoldingPreIssue: '90.00', promoterHoldingPostIssue: null })).toBe(true);
    expect(hasAnyHolding({ promoterHoldingPreIssue: null, promoterHoldingPostIssue: null })).toBe(false);
    expect(hasAnyHolding(null)).toBe(false);
  });
});

describe('advertHoldingRange (requirement 2B.15)', () => {
  const rows = [{ pricingEvent: 'PRICE_BAND_AD', holdingPostPctAtFloor: '74.45', holdingPostPctAtCap: '75.03' }];
  const band = { floor: 100, cap: 106 };
  const proven = [row('PRICE_BAND_AD', { advertHoldingPost: { floor: 74.45, cap: 75.03 } })];

  it('gives the range while the price is not fixed', () => {
    expect(advertHoldingRange(rows, proven, false, band)).toEqual({ floorPct: 74.45, capPct: 75.03 });
  });

  it('gives nothing once the price is fixed, unless both ends are one figure', () => {
    expect(advertHoldingRange(rows, proven, true, band)).toBeNull();
    const one = [{ ...rows[0], holdingPostPctAtCap: '74.45' }];
    expect(advertHoldingRange(one, [row('PRICE_BAND_AD', { advertHoldingPost: { floor: 74.45, cap: 74.45 } })], true, band))
      .toEqual({ floorPct: 74.45, capPct: 74.45 });
  });

  it('keeps figures saved under the older check hidden', () => {
    expect(advertHoldingRange(rows, [row('PRICE_BAND_AD', { method: 'FILING_EXTRACTION' })], false, band)).toBeNull();
    expect(advertHoldingRange(rows, [], false, band)).toBeNull();
    expect(advertHoldingRange(rows, null, false, band)).toBeNull();
  });

  it('gives nothing when the stored pair differs from the proven one, or one end is missing', () => {
    expect(advertHoldingRange([{ ...rows[0], holdingPostPctAtFloor: '74.46' }], proven, false, band)).toBeNull();
    expect(advertHoldingRange([{ ...rows[0], holdingPostPctAtCap: null }], proven, false, band)).toBeNull();
  });

  it("gives nothing for an advert of another price band", () => {
    const old = [{ ...rows[0], priceFloor: '100.00', priceCap: '106.00' }];
    expect(advertHoldingRange(old, proven, false, band)).not.toBeNull();
    expect(advertHoldingRange(old, proven, false, { floor: 110, cap: 116 })).toBeNull();
  });
});
