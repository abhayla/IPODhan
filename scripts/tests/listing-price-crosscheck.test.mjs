import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findListingPriceDisagreements, parseReport25Rows, listingReportUrl, listingReportWindows,
} from '../lib/listing-price-crosscheck.mjs';

const rep = parseReport25Rows([
  { Company: 'Alpha Ltd', '~isin': 'INE000A01011', 'Listing Date': 'Dec 03, 2026', 'Close Price on Listing (Rs.)': '120.50' },
  { Company: 'Beta Industries Limited', '~isin': '', 'Listing Date': 'Dec 05, 2026', 'Close Price on Listing (Rs.)': '88' },
  { Company: 'No Price Ltd', '~isin': 'INE000C01013', 'Listing Date': 'Dec 05, 2026', 'Close Price on Listing (Rs.)': '' },
]);
const db = (o) => ({ id: 1, slug: 's', name: 'X', isin: null, listingDate: '2026-12-03', listingPrice: 1, dataSource: 'SCRAPER', ...o });

test('a scraper price that differs from the report is named with both values', () => {
  const v = findListingPriceDisagreements([db({ id: 7, slug: 'alpha-ltd', name: 'Alpha Ltd', isin: 'INE000A01011', listingPrice: 99 })], rep);
  assert.equal(v.offenders.length, 1);
  assert.match(v.offenders[0].detail, /alpha-ltd.*99.*120.5/);
});
test('a difference inside 0.01 and an exact match pass', () => {
  const v = findListingPriceDisagreements([
    db({ isin: 'INE000A01011', listingPrice: 120.505 }),
    db({ id: 2, name: 'Beta Industries Ltd', isin: null, listingDate: '2026-12-05', listingPrice: 88 }),
  ], rep);
  assert.equal(v.offenders.length, 0);
  assert.equal(v.compared, 2);
});
test('admin and exchange prices are not judged; unmatched IPOs are counted not failed', () => {
  const v = findListingPriceDisagreements([
    db({ isin: 'INE000A01011', listingPrice: 5, dataSource: 'MANUAL' }),
    db({ id: 3, name: 'Gamma Ltd', listingDate: '2026-12-09' }),
  ], rep);
  assert.equal(v.offenders.length, 0);
  assert.equal(v.unmatched, 1);
});
test('same name on a different listing date is not matched', () => {
  const v = findListingPriceDisagreements([db({ name: 'Beta Industries', listingDate: '2026-11-01', listingPrice: 1 })], rep);
  assert.equal(v.compared, 0);
});
test('rows with no close price are dropped by the parser', () => assert.equal(rep.length, 2));
test('url ends in `all` and windows cover both fiscal years of this and last year', () => {
  assert.match(listingReportUrl({ cat: 'sme', year: 2026, range: '2026-27' }), /\/25\/1\/10\/2026\/2026-27\/0\/sme\/all\?/);
  const w = listingReportWindows('2026-12-18');
  assert.ok(w.some((x) => x.year === 2026 && x.range === '2025-26'));
  assert.ok(w.some((x) => x.year === 2025 && x.range === '2025-26' && x.cat === 'sme'));
});
