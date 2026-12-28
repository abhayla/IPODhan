import { describe, it, expect } from 'vitest';
import { toPublicIpo } from '@/lib/db/public-ipo-view';

const shares = (v: number | null) => toPublicIpo({ ipoDetails: { promoterSharesHeld: v, faceValue: '1.00' } }).ipoDetails;

describe('promoter shares on a public page', () => {
  // Travelstack showed 28: a scan split "28,61,460". SFC and Runwal showed 1.
  it.each([28, 1, 9999])('hides an impossibly small count (%i) and keeps the rest', (v) => {
    expect(shares(v)).toEqual({ promoterSharesHeld: null, faceValue: '1.00' });
  });

  it.each([10000, 36502620, null])('keeps %s', (v) => {
    expect(shares(v)).toEqual({ promoterSharesHeld: v, faceValue: '1.00' });
  });
});
