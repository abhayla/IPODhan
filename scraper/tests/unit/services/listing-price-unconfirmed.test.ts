import { describe, expect, it } from 'vitest';
import { reportUnconfirmedPrices } from '../../../src/services/listing-price-unconfirmed.js';
import type { ListingDayCandidate } from '../../../src/scrapers/listing-day-price-step.js';

const c = (id: string, listingDate: string, fileConfirmedBy: string | null = null) =>
  ({ id, slug: id, companyName: id, listingDate, fileConfirmedBy }) as ListingDayCandidate;

describe('a price no daily file confirmed after 2 trading days', () => {
  it('goes into the digest once a day; a newer or confirmed one does not', async () => {
    const claims = new Set<string>();
    const recorded: string[] = [];
    const deps = {
      today: '2026-12-29', // Tuesday; 25 Dec is a holiday
      isHoliday: async (d: string) => d === '2026-12-25',
      isClaimed: async (k: string) => claims.has(k),
      claim: async (k: string) => { claims.add(k); },
      record: async (e: { slug: string }) => { recorded.push(e.slug); },
    };
    // Thu 24 -> Mon 28 and Tue 29 are two trading days; Mon 28 -> only the 29th.
    const rows = [c('old', '2026-12-24'), c('yesterday', '2026-12-28'), c('confirmed', '2026-12-24', 'NSE')];
    expect(await reportUnconfirmedPrices(rows, deps)).toEqual(['old']);
    expect(await reportUnconfirmedPrices(rows, deps)).toEqual([]);
    expect(recorded).toEqual(['old']);
  });
});
