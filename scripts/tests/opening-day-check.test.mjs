import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../ops/opening-day-check.py');
// price band adverts of Oswal Cables and Shriram Food, as OCR read them on 27 Dec 2026 (cut to the lines used)
const OSWAL = `DETAILS OF THE PRICE/EARNING (P/E) RATIO
PRICE BAND: 100 TO 106 PER EQUITY SHARE. BIDS CAN BE MADE FOR A MINIMUM OF 141 EQUITY SHARES
THE LOWER END OF THE PRICE BAND IS 65.33 TIMES. upper end of the Price band is 69.25 times
BID/OFFER OPENS ON: MONDAY, DECEMBER 28, 2026 BID/OFFER CLOSES ON: WEDNESDAY, DECEMBER 30, 2026
MUFG Intime India Private Limited Pantomath Capital Advisors Private Limited`;
const SHRIRAM = `PRICE BAND: 100 TO 106 PER EQUITY SHARE. EMPLOYEE RESERVATION PORTION: UP TO 1,00,000 EQUITY SHARES
(R in lakhs) | Fresh Issue 2,12,00,000 11,019.00 2,12,00,000 12,079.00 | Offer for Sale 52,00,000 2,704.00`;

const page = (lines) => ['Price band', '₹100 to ₹106', ...lines].join('\n');

function run(pageText, advert) {
  const dir = mkdtempSync(join(tmpdir(), 'opening-'));
  writeFileSync(join(dir, 'page.txt'), pageText);
  writeFileSync(join(dir, 'advert.txt'), advert);
  const r = spawnSync('python3', [script, '--page', join(dir, 'page.txt'), '--advert', join(dir, 'advert.txt')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

test('a P/E the advert does not print is flagged with what the advert prints', () => {
  const out = run(page(['Price-to-Earnings (P/E), FY2026, restated', '65.36x to 69.28x']), OSWAL);
  assert.match(out, /DIFFERS\s+P\/E: page shows 69\.28x \(advert prints 69\.25/);
  assert.match(out, /DIFFERS\s+P\/E: page shows 65\.36x \(advert prints 65\.33/);
  assert.match(out, /OK: price band/);
  const right = run(page(['Price-to-Earnings (P/E), FY2026, restated', '65.33x to 69.25x']), OSWAL);
  assert.doesNotMatch(right, /DIFFERS/);
});

test('a fresh issue a little off the advert figure is flagged; the advert figure passes', () => {
  assert.match(run(page(['Fresh issue', '₹120.84 Cr']), SHRIRAM), /DIFFERS\s+fresh issue: page shows ₹120\.84 Cr \(advert prints 120\.79/);
  assert.match(run(page(['Fresh issue', '₹120.79 Cr']), SHRIRAM), /OK: price band, fresh issue/);
});

test('an employee reservation the page leaves out is flagged', () => {
  const list = ['Issue reservation', 'Retail Individual Investors (RII) At least 70.00%', 'IPO lot size'];
  assert.match(run(page(list), SHRIRAM), /DIFFERS\s+employee reservation/);
  assert.doesNotMatch(run(page([...list.slice(0, 2), 'Employee Reservation Up to 1,00,000 shares', 'IPO lot size']), SHRIRAM), /DIFFERS\s+employee/);
});

test('a figure the advert does not print is not checked, never passed or failed', () => {
  const out = run(page(['Offer for sale', '₹135.00 Cr', 'Lot size', '141 shares']), 'PRICE BAND: 100 TO 106');
  assert.match(out, /NOT CHECKED\s+offer for sale: .*no figure found beside its label/);
  assert.match(out, /NOT CHECKED\s+lot size/);
  assert.doesNotMatch(out, /OK:.*offer for sale/);
});

test('a blank on the page is reported when the advert prints it, and dates and names are compared', () => {
  const lines = ['Market cap', 'Not confirmed yet', 'Opens Mon 28 Dec', 'Closes Thu 31 Dec', 'Registrar to the issue', 'KFin Technologies Limited'];
  const out = run(page(lines), `${OSWAL}\nPost-Offer market capitalization 23,034.00`);
  assert.match(out, /BLANK\s+market cap/);
  assert.match(out, /DIFFERS\s+close date: page shows 31 Dec \(advert prints 30 Dec\)/);
  assert.match(out, /DIFFERS\s+registrar/);
  assert.match(out, /OK: price band, open date/);
  assert.match(out, /OPENING_DAY ipos=1 differs=2 blank=1/);
});

// lines of the same adverts that carry the labelled amounts and P/E
const SHRIRAM_TABLE = `${SHRIRAM} 52,00,000 2,964.00
TOTAL OFFER SIZE 2,64,00,000 13,723.00* 2,64,00,000 15,043.00*`;
const OSWAL_PE = `${OSWAL}
WEIGHTED AVERAGE P/E. THE LOWER END OF THE PRICE BAND IS 65.33 TIMES AS COMPARED TO THE AVERAGE INDUSTRY PEER GROUP P/E RATIO OF 36.15 TIMES
THE UPPER END AND LOWER END OF THE PRICE BAND IS 69.25 TIMES AND 65.33 TIMES RESPECTIVELY
THE CAP PRICE IS 21.20 TIMES OF THE FACE VALUE`;
const pe = (value) => page(['Price-to-Earnings (P/E), FY2026, restated', value]);

test('the closing date is never read as the opening date', () => {
  assert.match(run(page(['Opens Wed 30 Dec']), OSWAL), /DIFFERS\s+open date: page shows 30 Dec \(advert prints 28 Dec\)/);
  assert.match(run(page(['Opens Mon 28 Dec', 'Closes Wed 30 Dec']), OSWAL), /OK: price band, open date, close date/);
  assert.match(run(page(['Opens Wed 30 Dec']), 'BID/OFFER OPENS ON: [.] BID/OFFER CLOSES ON: DECEMBER 30, 2026'),
    /NOT CHECKED\s+open date/);
});

test('an amount is right only against its own labelled figure', () => {
  // each value is printed in the advert, but as another label's figure or at the floor price
  for (const [label, wrong] of [['Fresh issue', '29.64'], ['Offer for sale', '120.79'], ['Fresh issue', '110.19'], ['Issue size', '137.23']]) {
    assert.match(run(page([label, `₹${wrong} Cr`]), SHRIRAM_TABLE), new RegExp(`DIFFERS\\s+${label.toLowerCase()}`), wrong);
  }
  const right = run(page(['Fresh issue', '₹120.79 Cr', 'Offer for sale', '₹29.64 Cr', 'Issue size', '₹150.43 Cr']), SHRIRAM_TABLE);
  assert.match(right, /OK: price band, fresh issue, offer for sale, issue size/);
  const prose = 'PRICE BAND: 100 TO 106. AGGREGATING UPTO ₹3,000.00 MILLION BY YOUR COMPANY (THE "FRESH ISSUE")';
  assert.match(run(page(['Fresh issue', '₹300.00 Cr']), prose), /OK: price band, fresh issue/);
});

test('a P/E is right only against the advert figure for that end of the price band', () => {
  assert.match(run(pe('36.15x'), OSWAL_PE), /DIFFERS\s+P\/E: page shows 36\.15x/); // the industry average
  assert.match(run(pe('21.20x'), OSWAL_PE), /DIFFERS\s+P\/E: page shows 21\.20x/); // times the face value
  assert.match(run(pe('65.33x to 69.25x'), OSWAL_PE), /OK: price band, P\/E/);
  for (const wrong of ['69.25x to 65.33x', '69.25x to 69.25x', '65.33x to 65.33x']) {
    assert.match(run(pe(wrong), OSWAL_PE), /DIFFERS\s+P\/E/, wrong);
  }
  assert.match(run(page(['Acme is priced at 65.33x earnings.']), OSWAL_PE), /DIFFERS\s+P\/E: page shows 65\.33x \(advert prints 69\.25\)/);
  assert.match(run(page(['Price-to-Earnings (P/E), FY2026, restated', '69.25x to 70.00x']), OSWAL_PE), /DIFFERS\s+P\/E: page shows 69\.25x \(advert prints 65\.33\)/);
  assert.match(run(pe('69.25x'), OSWAL_PE), /OK: price band, P\/E/); // a lone figure may be either end's
  assert.match(run(pe('64.00x to 69.25x'), OSWAL_PE), /DIFFERS\s+P\/E: page shows 64\.00x \(advert prints 65\.33\)/);
});

test('a labelled figure far off is DIFFERS; a label that is not found is NOT CHECKED, never OK', () => {
  assert.match(run(page(['Fresh issue', '₹500.00 Cr']), SHRIRAM_TABLE), /DIFFERS\s+fresh issue: .*advert prints 120\.79/);
  const unlabelled = run(page(['Fresh issue', '₹120.79 Cr', 'Price-to-Earnings (P/E), FY2026', '69.25x']),
    'PRICE BAND: 100 TO 106. SOME TABLE (IN LAKHS) 12,079.00 69.25 TIMES');
  assert.match(unlabelled, /NOT CHECKED\s+fresh issue/);
  assert.match(unlabelled, /NOT CHECKED\s+P\/E/);
});

test('the anchor day is never read as the opening or closing date', () => {
  // as OCR read the Conceptia and Transline adverts
  for (const anchor of ['ANCHOR PORTION ISSUE OPENS/CLOSES ON: DECEMBER 24, 2026', 'ANCHOR BID OPENS AND I CLOSES ON: DECEMBER 24, 2026',
    'ANCHOR PORTION ISSUE OPENS ON: DECEMBER 24, 2026']) {
    const out = run(page(['Opens Thu 24 Dec', 'Closes Thu 24 Dec']),
      `${anchor}\nBID/ISSUE OPENS ON: DECEMBER 28, 2026\nBID/OFFER CLOSES ON: DECEMBER 30, 2026`);
    assert.match(out, /DIFFERS\s+open date: page shows 24 Dec \(advert prints 28 Dec\)/, anchor);
    assert.match(out, /DIFFERS\s+close date: page shows 24 Dec \(advert prints 30 Dec\)/, anchor);
  }
});
