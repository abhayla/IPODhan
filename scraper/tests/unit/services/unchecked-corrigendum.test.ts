import { describe, it, expect, vi } from 'vitest';
import { hasUncheckedCorrigendum, isCorrigendum } from '../../../src/services/unchecked-corrigendum';

// The document rows ipodhan.com serves for Apar Advertisers and for an IPO with no corrigendum (24 Dec 2026).
const APAR = [
  { type: 'RHP', url: 'https://www.bseindia.com/downloads/ipo/RHPANDGID_171220262003.zip' },
  { type: 'RHP', url: 'https://www.bseindia.com/downloads/ipo/Corrigendum to RHP-AAL_171220262003.zip' },
];
const LALBABA = [{ type: 'RHP', url: 'https://nsearchives.nseindia.com/content/ipo/RHP_LALBABA.zip' }];
const db = (rows: unknown[]) => ({ execute: vi.fn(async () => ({ rows })) });

describe('hasUncheckedCorrigendum', () => {
  it('finds a corrigendum filed under the RHP type by its file name', async () => {
    expect(await hasUncheckedCorrigendum(db(APAR), 'ipo')).toBe(true);
  });

  it('finds one by its document type', () => {
    expect(isCorrigendum({ type: 'CORRIGENDUM', url: 'https://example.invalid/notice.pdf' })).toBe(true);
  });

  it('is false for an IPO with the offer document alone', async () => {
    expect(await hasUncheckedCorrigendum(db(LALBABA), 'ipo')).toBe(false);
  });
});

describe('an addendum', () => {
  it('counts as unchecked, like a corrigendum', () => {
    expect(isCorrigendum({ type: 'ADDENDUM', url: 'https://example.invalid/Addendum_APPL_23012026.pdf' })).toBe(true);
  });

  it('does not count when it is really a price band advertisement stored as one', () => {
    expect(isCorrigendum({ type: 'ADDENDUM', url: 'https://example.invalid/PriceBandAdvertisement.pdf' })).toBe(false);
    expect(isCorrigendum({ type: 'ADDENDUM', url: 'https://example.invalid/a.pdf', title: 'Price Band Advertisement' })).toBe(false);
  });
});
