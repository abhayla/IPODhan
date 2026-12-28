import { describe, expect, it } from 'vitest';
import { printedValuation } from '@/lib/services/printed-valuation';

// E-valuation-advert-hidden: figures from Integris Medtech's and Hotel Polo's stored rows.
const advert = {
  pricingEvent: 'PRICE_BAND_AD',
  priceFloor: '450',
  priceCap: '473',
  sharesAtFloor: 13333333,
  sharesAtCap: 12684989,
  freshSharesAtFloor: 13333333,
  freshSharesAtCap: 12684989,
  ofsShares: 10837266,
  totalSharesAtFloor: 24170599,
  totalSharesAtCap: 23522255,
  mcapAtFloor: '54752120000',
  mcapAtCap: '57243900000',
  peAtFloor: '16.65',
  peAtCap: '17.50',
  ronwWeighted3y: '4.27',
  faceValueMultipleFloor: '450',
  faceValueMultipleCap: '473',
};
const blank = Object.fromEntries(Object.keys(advert).map((k) => [k, null])) as { [K in keyof typeof advert]: null };
const rhp = { ...blank, pricingEvent: 'PROSPECTUS', ofsShares: 10837266 };

describe('printedValuation: a prospectus row does not hide what only the advert prints', () => {
  it('takes each column the prospectus row lacks from the advert, and names it', () => {
    const out = printedValuation([advert, rhp])!;
    expect(out).toMatchObject({
      pricingEvent: 'PROSPECTUS',
      priceFloor: '450',
      priceCap: '473',
      freshSharesAtCap: 12684989,
      totalSharesAtCap: 23522255,
      totalSharesAtFloor: 24170599,
      ofsShares: 10837266,
      ronwWeighted3y: '4.27',
      faceValueMultipleCap: '473',
    });
    expect(out.advertColumns).toEqual(
      expect.arrayContaining(['priceCap', 'freshSharesAtCap', 'totalSharesAtCap', 'ronwWeighted3y', 'faceValueMultipleCap'])
    );
    expect(out.advertColumns).not.toContain('ofsShares');
  });

  it('keeps every value the prospectus row holds', () => {
    const out = printedValuation([advert, { ...rhp, ronwWeighted3y: '5.00', priceCap: '473' }])!;
    expect(out.ronwWeighted3y).toBe('5.00');
    expect(out.advertColumns).not.toContain('ronwWeighted3y');
  });

  it('takes no share count from an advert whose offer for sale count differs', () => {
    const out = printedValuation([advert, { ...rhp, ofsShares: 9000000 }])!;
    expect(out).toMatchObject({ ofsShares: 9000000, freshSharesAtCap: null, sharesAtCap: null, totalSharesAtCap: null });
  });

  it('takes no share count when the two documents would not add up', () => {
    const out = printedValuation([{ ...advert, ofsShares: null }, { ...rhp, ofsShares: 9000000 }])!;
    expect(out).toMatchObject({ freshSharesAtCap: null, totalSharesAtCap: null, totalSharesAtFloor: null });
  });

  it('takes no share count it cannot check against the prospectus count', () => {
    const totalOnly = { ...advert, sharesAtFloor: null, sharesAtCap: null, freshSharesAtFloor: null, freshSharesAtCap: null, ofsShares: null };
    expect(printedValuation([totalOnly, rhp])!.totalSharesAtCap).toBeNull();
  });

  it('adds up across the two documents when the advert prints no offer for sale count', () => {
    const newIssue = { ...advert, ofsShares: null, totalSharesAtCap: 12684989, totalSharesAtFloor: 13333333 };
    expect(printedValuation([newIssue, { ...rhp, ofsShares: 0 }])).toMatchObject({
      ofsShares: 0,
      freshSharesAtCap: 12684989,
      totalSharesAtCap: 12684989,
    });
  });

  it('reads the older shares column as the fresh count', () => {
    const oldAdvert = { ...advert, freshSharesAtFloor: null, freshSharesAtCap: null };
    expect(printedValuation([oldAdvert, rhp])!.freshSharesAtCap).toBe(12684989);
  });

  it('shows no advert figure of a different price band as the prospectus price', () => {
    const final = { ...rhp, priceFloor: '460', priceCap: '460' };
    const out = printedValuation([advert, final])!;
    expect(out).toMatchObject({
      priceCap: '460',
      freshSharesAtCap: null,
      totalSharesAtCap: null,
      faceValueMultipleCap: null,
    });
    expect(out.ronwWeighted3y).toBe('4.27');
  });

  it('shows no advert price the IPO band contradicts, where the prospectus row prints none', () => {
    const out = printedValuation([advert, rhp], { priceFloor: 460, priceCap: 484 })!;
    expect(out).toMatchObject({ priceCap: null, totalSharesAtCap: null, ofsShares: 10837266 });
    expect(printedValuation([advert, rhp], { priceFloor: 450, priceCap: 473 })!.priceCap).toBe('473');
  });

  it('takes not even the offer for sale count from an advert for another price band', () => {
    const final = { ...blank, pricingEvent: 'PROSPECTUS', priceCap: '460' };
    expect(printedValuation([advert, final])!.ofsShares).toBeNull();
  });

  it('does not put one document\'s count at the cap beside the other\'s at the floor unproven', () => {
    const capOnly = { ...rhp, freshSharesAtCap: 12684989 };
    const noTotals = { ...advert, totalSharesAtFloor: null, totalSharesAtCap: null };
    expect(printedValuation([noTotals, capOnly])!.freshSharesAtFloor).toBeNull();
  });

  it('takes no advert count that does not add up, even beside a prospectus row with none', () => {
    const out = printedValuation([{ ...advert, totalSharesAtCap: 99 }, { ...blank, pricingEvent: 'PROSPECTUS' }])!;
    expect(out).toMatchObject({ freshSharesAtCap: null, totalSharesAtCap: null, ofsShares: null });
  });

  it('is the advert row itself when there is no prospectus row', () => {
    const out = printedValuation([advert])!;
    expect(out).toMatchObject({ pricingEvent: 'PRICE_BAND_AD', totalSharesAtCap: 23522255 });
    expect(out.advertColumns).toEqual([]);
  });
});
