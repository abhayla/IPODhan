import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { detailOf } from '../../../src/services/bse-ipo-no-link.js';
import { planBseKeyLinks, type KeyRow } from '../../../src/services/bse-ipo-no-link-plan.js';
import type { BSEDetailRow } from '../../../src/scrapers/bse-api-scraper.js';

// Real BSE detail records (23 Dec 2026). BSE states no Price_Band on a fixed-price issue.
const real = JSON.parse(
  readFileSync(new URL('../../fixtures/bse/bse-detail-blank-price-band-2026-12-23.json', import.meta.url), 'utf8')
) as Record<string, BSEDetailRow>;

const metaTech: KeyRow = {
  id: 'meta',
  slug: 'meta-tech-ventures',
  companyName: 'Meta Tech Ventures',
  status: 'LISTED',
  openDate: '2026-12-15',
  closeDate: '2026-12-17',
  priceMax: 77,
  lotSize: 1600,
  inScope: true,
  held: false,
  hasBseKey: false,
  bseKeyNeedsPerson: false,
};
const plan = (row: KeyRow) => {
  const details = [detailOf(8144, real['8144'])].filter((d) => d !== null);
  return planBseKeyLinks([row], details, new Set(), { today: '2026-12-23', closedWithinDays: 45 }).map((d) => d.verdict);
};

describe('BSE key for a fixed-price issue (blank Price_Band)', () => {
  it('links Meta Tech Ventures to its BSE issue number', () => {
    expect(plan(metaTech)).toEqual(['LINK']);
  });

  it('reads a second real fixed-price record', () => {
    expect(detailOf(7942, real['7942'])).toMatchObject({ ipoNo: 7942, open: '2026-09-07', close: '2026-09-09', priceMax: null, lot: 2000 });
  });

  it('writes nothing when a date or the lot differs', () => {
    expect(plan({ ...metaTech, closeDate: '2026-12-18' })).toEqual(['DATE_DIFFERS']);
    expect(plan({ ...metaTech, lotSize: 1200 })).toEqual(['DATE_DIFFERS']);
  });

  it.each([
    ['8160', 'no market lot'],
    ['7857', 'rights: lot 1 and no lead manager'],
    ['7912', 'offer for sale'],
  ])('still skips %s (%s)', (no) => {
    expect(detailOf(Number(no), real[no])).toBeNull();
  });
});
