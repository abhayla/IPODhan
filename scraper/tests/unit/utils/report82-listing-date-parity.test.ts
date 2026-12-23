import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { report82ListingDate } from '../../../src/utils/report82-listing-date.js';
// @ts-expect-error plain-Node audit script, no types
import { report82ListingDate as auditListingDate } from '../../../../scripts/lib/reference-diff.mjs';

const fixture = JSON.parse(
  readFileSync(new URL('../../fixtures/chittorgarh-report82-listing-date-rows.json', import.meta.url), 'utf8')
) as Array<Record<string, unknown>>;

const edgeRows: Array<Record<string, unknown>> = [
  { 'Listing Date': '', '~ListingDate': '2026-02-01T00:00:00.000Z' },
  { 'Listing Date': '31-Jul-2026 <span class="badge">T</span>', '~ListingDate': '2026-08-03T00:00:00.000Z' },
  { 'Listing Date': '1-feb-2026' },
  { 'Listing Date': '1-Xyz-2026', '~ListingDate': '' },
  {},
  { 'Listing Date': '', '~ListingDate': '2027-03-26T12:42:50.000Z' },
];

describe('the audit and the scraper read one listing date (F-253)', () => {
  it('never states a clock-made placeholder as a listing date', () => {
    expect(report82ListingDate({ 'Listing Date': '', '~ListingDate': '2027-03-26T12:42:50.000Z' })).toBeUndefined();
  });

  it('agrees on every real differing row and the edge shapes', () => {
    for (const row of [...fixture, ...edgeRows]) {
      expect(auditListingDate(row) ?? undefined, String(row['Listing Date'])).toBe(report82ListingDate(row));
    }
  });
});
