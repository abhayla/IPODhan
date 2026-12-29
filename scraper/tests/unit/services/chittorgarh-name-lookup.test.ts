// Requirement 1.16, row E-cg-name-word-spacing: Chittorgarh spells some names with other spaces.
import { describe, it, expect, vi } from 'vitest';

const listMock = vi.fn();
vi.mock('../../../src/scrapers/chittorgarh-scraper.js', () => ({
  scrapeChittorgarhIPOs: (...a: unknown[]) => listMock(...a),
}));

import { buildChittorgarhFetcher, ChittorgarhFieldFetcherState } from '../../../src/services/field-plan-walk-chittorgarh-fetcher.js';

const STORED = { companyName: 'Eco Fuel Systems (India) Limited', openDate: '2026-12-21', listingExchanges: ['NSE'] };
const LISTED = { companyName: 'Ecofuel Systems India Ltd.', openDate: '2026-12-21', listingExchange: 'NSE', issueSize: 500 };

async function ask(rows: unknown[], stored: Record<string, unknown> = STORED) {
  listMock.mockResolvedValue({ ipos: rows, errors: [] });
  const ipoRepository = { findById: vi.fn().mockResolvedValue(stored) } as never;
  const fetcher = buildChittorgarhFetcher({ ipoRepository, isChittorgarhCapable: () => true }, new ChittorgarhFieldFetcherState());
  return fetcher('00000000-0000-4000-8000-000000000116', 'ipos', '', 'issue_size');
}

describe('CHITTORGARH list lookup: a name that differs only in spaces, brackets, dots and the legal ending', () => {
  it('finds Eco Fuel as Chittorgarh spells it', async () => {
    expect(await ask([LISTED])).toMatchObject({ value: 500 });
  });

  it('prefers the exact name over a spacing-only one', async () => {
    const exact = { ...LISTED, companyName: 'Eco Fuel Systems (India) Ltd.', issueSize: 700 };
    expect(await ask([LISTED, exact])).toMatchObject({ value: 700 });
  });

  it('accepts a list row that names both exchanges', async () => {
    expect(await ask([{ ...LISTED, listingExchange: 'BOTH' }])).toMatchObject({ value: 500 });
  });

  it.each([
    ['a different name', { ...LISTED, companyName: 'Ecofuel Systems Ltd.' }],
    ['a partial name', { ...LISTED, companyName: 'Ecofuel Systems India Trading Ltd.' }],
    ['another exchange', { ...LISTED, listingExchange: 'BSE' }],
    ['another IPO year', { ...LISTED, openDate: '2025-12-21' }],
    ['no open date on the list row', { ...LISTED, openDate: '' }],
  ])('gives no match for %s', async (_why, row) => {
    expect(await ask([row])).toMatchObject({ outcome: 'NOT_AVAILABLE_YET' });
  });

  it('gives no match when the stored row has no open date to take a year from', async () => {
    expect(await ask([LISTED], { ...STORED, openDate: null })).toMatchObject({ outcome: 'NOT_AVAILABLE_YET' });
  });

  it('gives no match when two list entries become equal', async () => {
    const other = { ...LISTED, companyName: 'Eco Fuel Systems (India) Pvt. Ltd', issueSize: 900 };
    const two = [{ ...LISTED }, { ...other, companyName: 'EcoFuel Systems India Limited' }];
    expect(await ask(two)).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
  });
});
