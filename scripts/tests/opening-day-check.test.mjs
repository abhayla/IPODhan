import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../ops/opening-day-check.py');
// price band adverts of Oswal Cables and Shriram Food, as OCR read them on 27 Dec 2026 (cut to the lines used)
const OSWAL = `PRICE BAND: 100 TO 106 PER EQUITY SHARE. BIDS CAN BE MADE FOR A MINIMUM OF 141 EQUITY SHARES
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
  assert.match(out, /NOT CHECKED\s+offer for sale: .*does not print/);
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
