/** The live listing step and the stored-row repair: which IPOs are read, and what is written for them. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  runListingDayPrices,
  selectListingDayCandidates,
  type ListingDayCandidate,
} from '../../../src/scrapers/listing-day-price-step.js';
import { parseDailyFile, type Exchange } from '../../../src/services/listing-day-price.js';

const rows = (exchange: Exchange, day: string) =>
  parseDailyFile(readFileSync(new URL(`../../fixtures/exchange-daily/${exchange.toLowerCase()}-${day}.csv`, import.meta.url), 'utf8'), exchange)!;

const fibe: ListingDayCandidate = {
  id: 'fibe', slug: 'fibe', companyName: 'Fibe', offeringType: 'IPO', listingDate: '2026-12-17', isin: null,
  bseScripCode: null, symbol: 'FIBE', issuePrice: 179, listingExchanges: ['NSE', 'BSE'], designatedExchange: null,
  storedSource: 'SCRAPER', storedListingPrice: 193, storedOpen: null,
};

describe('selectListingDayCandidates', () => {
  const at = (over: Partial<ListingDayCandidate>) => ({ ...fibe, ...over });
  it('the live step reads recent listings that have no exchange price yet, and nothing else', () => {
    const list = [
      at({ id: 'due' }),
      at({ id: 'done', storedOpen: '175.10' }),
      at({ id: 'old', listingDate: '2026-10-01' }),
      at({ id: 'future', listingDate: '2026-12-30' }),
      at({ id: 'rights', offeringType: 'RIGHTS' }),
      at({ id: 'admin', storedSource: 'MANUAL' }),
      at({ id: 'admin-held-with-its-day-read', adminHeld: true, storedClose: '193.00' }),
    ];
    expect(selectListingDayCandidates(list, '2026-12-23', 45).map((c) => c.id)).toEqual(['due']);
  });
  it('still reads an admin-held row that has no day close, for high, low and close', () => {
    expect(selectListingDayCandidates([at({ id: 'held', adminHeld: true, storedOpen: '200.00' })], '2026-12-23', 45)).toHaveLength(1);
  });
  it('the repair (no window) takes the older ones too', () => {
    expect(selectListingDayCandidates([at({ id: 'old', listingDate: '2026-10-01' })], '2026-12-23', null)).toHaveLength(1);
  });
});

describe('runListingDayPrices', () => {
  it('writes the open for Fibe, finds its ISIN, and reads each day file once', async () => {
    const asked: string[] = [];
    const written: unknown[] = [];
    const summary = await runListingDayPrices([fibe, { ...fibe, id: 'twin', slug: 'twin', symbol: 'NOPE' }], {
      fetchFile: async (exchange, day) => {
        asked.push(`${exchange} ${day}`);
        return { state: 'ok', url: 'u', rows: rows(exchange, '20261217') };
      },
      write: async (c, d) => { written.push([c.id, d.open, d.close, d.isin, d.exchange]); },
    });
    expect(written).toEqual([['fibe', 175.1, 193, 'INE563X01029', 'BSE']]);
    expect(asked.sort()).toEqual(['BSE 2026-12-17', 'NSE 2026-12-17']);
    expect(summary).toMatchObject({ written: ['fibe'], none: { 'no-row': ['twin'] }, failed: [] });
  });
  it('one failed write is named with its cause and does not stop the next', async () => {
    const summary = await runListingDayPrices([{ ...fibe, id: 'a', slug: 'a' }, { ...fibe, id: 'b', slug: 'b' }], {
      fetchFile: async (exchange) => ({ state: 'ok', url: 'u', rows: rows(exchange, '20261217') }),
      write: async (c) => { if (c.id === 'a') throw new Error('boom'); },
    });
    expect(summary.written).toEqual(['b']);
    expect(summary.failed[0]).toContain('a: boom');
  });
});
