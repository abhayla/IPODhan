import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
  assert.match(out, /OPENING_DAY ipos=1 differs=2 /);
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

// W12-01, requirement 12.7: share counts, fixed price issues, the run record and which IPOs are picked
const SHARES = `PRICE BAND: 77 TO 81. INITIAL PUBLIC OFFER OF UP TO 26,01 ,600 EQUITY SHARES OF FACE VALUE 10 EACH
AN OFFER FOR SALE OF UP TO 4,933,766 EQUITY SHARES OF FACE VALUE OF 5 EACH BY MANAK CHAND TALERA
Surendra Talera Promoter Group Selling Shareholder Up to 1,434,234 Equity Shares`;
const sellers = (first, second) => ['Who is selling shares', 'Seller Type Offered (up to)',
  `Manak Chand Talera Promoter group ${first} shares`, `Surendra Talera Promoter group ${second} shares`, 'From the offer document.'];

test('share counts are compared with the advert: issue size in shares and each selling shareholder', () => {
  const right = run(['Issue size in shares', '26,01,600 shares At the upper price', ...sellers('49,33,766', '14,34,234')].join('\n'), SHARES);
  assert.match(right, /OK: .*issue size in shares, selling shareholder/);
  assert.match(right, /differs=0/);
  const wrong = run(['Issue size in shares', '26,10,600 shares At the upper price', ...sellers('49,33,766', '14,34,000')].join('\n'), SHARES);
  assert.match(wrong, /DIFFERS\s+issue size in shares: page shows 26,10,600 shares .*advert prints 2601600/);
  assert.match(wrong, /DIFFERS\s+selling shareholder: page shows Surendra Talera 14,34,000 .*advert prints 1434234/);
  assert.match(wrong, /differs=2/);
  assert.match(run('Price band\n₹77 to ₹81', SHARES), /BLANK\s+issue size in shares/);
  assert.match(run(sellers('49,33,766', '14,34,234').join('\n'), 'PRICE BAND: 77 TO 81'), /NOT CHECKED\s+selling shareholder/);
});

test('a fixed price issue is compared on its issue price', () => {
  const advert = 'PUBLIC ISSUE AT A PRICE OF Rs 84 PER EQUITY SHARE. ISSUE PRICE: 84';
  assert.match(run('Issue price\n₹84', advert), /OK: issue price/);
  const wrong = run('Issue price\n₹85', advert);
  assert.match(wrong, /DIFFERS\s+issue price: page shows ₹85 \(advert prints 84\)/);
  assert.doesNotMatch(wrong, /NOT CHECKED\s+price band/);
});

test('the run record lists every field with its status; one changed figure gives one difference', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opening-'));
  writeFileSync(join(dir, 'page.txt'), page(['Fresh issue', '₹120.84 Cr', 'Issue reservation', 'Employee Reservation Up to 1,00,000 shares', 'IPO lot size']));
  writeFileSync(join(dir, 'advert.txt'), SHRIRAM);
  const out = join(dir, 'record.json');
  const r = spawnSync('python3', [script, '--page', join(dir, 'page.txt'), '--advert', join(dir, 'advert.txt'), '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const record = JSON.parse(readFileSync(out, 'utf8'));
  const fields = record.ipos[0].fields;
  assert.deepEqual(fields.filter((f) => f.status === 'DIFFERS').map((f) => f.field), ['fresh issue']);
  assert.equal(record.ipos[0].unread, null);
  for (const f of fields) assert.match(f.status, /^(OK|DIFFERS|BLANK|NOT CHECKED)$/);
  assert.equal(record.counts.differs, 1);
});

/** A stand-in for the site: a two-page IPO list, one IPO page, its API and a scanned advert. */
async function site(list, run) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const base = `http://127.0.0.1:${server.address().port}`;
    if (url.pathname === '/api/ipos') {
      const n = Number(url.searchParams.get('page') || 1);
      return res.end(JSON.stringify({ data: list[n - 1] ?? [], meta: { page: n, hasMore: n < list.length } }));
    }
    if (url.pathname.startsWith('/api/ipos/')) return res.end(JSON.stringify({ data: { documents: [{ type: 'PRICE_BAND_AD', url: `${base}/ad.pdf` }] } }));
    if (url.pathname === '/ad.pdf') return res.end('%PDF-1.4 a scanned page with no text layer');
    return res.end('<div>Price band</div><div>₹100 to ₹106</div>');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  try { return await run(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}

function check(args) {
  return new Promise((done) => {
    const child = spawn('python3', [script, ...args], { env: { ...process.env, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (status) => done({ status, out }));
  });
}

test('an IPO on a later page of the list is picked up, and its scanned advert is NOT CHECKED, never OK', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opening-'));
  writeFileSync(join(dir, 'ocr.py'), 'print(\'{"pages": []}\')');
  await site([[{ slug: 'old', openDate: '2026-01-05' }], [{ slug: 'soon', openDate: '2026-12-31' }]], async (base) => {
    const out = join(dir, 'record.json');
    const r = await check(['--base', base, '--date', '2026-12-30', '--ocr', join(dir, 'ocr.py'), '--work', dir, '--out', out]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /NOT CHECKED\s+the whole page/);
    assert.doesNotMatch(r.out, /^OK:/m);
    const record = JSON.parse(readFileSync(out, 'utf8'));
    assert.deepEqual(record.ipos.map((i) => i.slug), ['soon']);
    assert.ok(record.ipos[0].unread);
  });
});

test('no IPO opening is 0 IPOs and a pass; an empty IPO list is a failure, not a pass', async () => {
  await site([[{ slug: 'old', openDate: '2026-01-05' }]], async (base) => {
    const r = await check(['--base', base, '--date', '2026-12-30']);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /OPENING_DAY ipos=0 differs=0/);
  });
  await site([[]], async (base) => {
    assert.notEqual((await check(['--base', base, '--date', '2026-12-30'])).status, 0);
  });
});

test('a share count OCR broke (commas out of place) is not read, so it proves no difference', () => {
  // as OCR read the Shriram advert: 2,64,00,000 came out as "264,0000"
  const out = run('Issue size in shares\n2,64,00,000 shares At the upper price', 'PRICE BAND: 52 TO 57. INITIAL PUBLIC OFFERINGOF UP TO264,0000 EQUITY SHARES');
  assert.match(out, /NOT CHECKED\s+issue size in shares/);
  assert.doesNotMatch(out, /DIFFERS/);
});

// the site leaves out the whole row of a value it does not have, so an absent line is the usual blank
const FULL = `PRICE BAND: 100 TO 106 PER EQUITY SHARE. MINIMUM OF 141 EQUITY SHARES
BID/OFFER OPENS ON: DECEMBER 28, 2026 BID/OFFER CLOSES ON: DECEMBER 30, 2026 COMMENCEMENT OF TRADING: JANUARY 4, 2027
AGGREGATING UP TO 3,000.00 MILLION BY OUR COMPANY (THE "FRESH ISSUE")
BOOK RUNNING LEAD MANAGER REGISTRAR TO THE OFFER
THE LOWER END OF THE PRICE BAND IS 65.33 TIMES. PRICE TO EARNINGS
QIB PORTION: NOT MORE THAN 50% NON-INSTITUTIONAL PORTION: NOT LESS THAN 15% RETAIL PORTION: NOT LESS THAN 35%`;

test('a value the page leaves out altogether is BLANK when the advert prints it', () => {
  const out = run('Share Add to My IPOs', FULL);
  for (const f of ['price band', 'lot size', 'open date', 'close date', 'listing date', 'fresh issue', 'issue size', 'QIB share', 'NII share',
    'retail share', 'P/E', 'registrar', 'lead managers']) assert.match(out, new RegExp(`BLANK\\s+${f.replace('/', '\\/')}:`), f);
  assert.doesNotMatch(out, /BLANK\s+(offer for sale|allotment date|market cap|holding)/); // not printed, so not a blank
});

test('the actual share of a category is checked against the limit the advert prints', () => {
  const table = (qib, retail) => page(['Issue reservation', 'Qualified Institutional Buyers (QIB)', 'Institutional investors', `${qib}% 12,28,800 No fixed number`,
    'Individual Investors', 'Applications for exactly 2 lots', `${retail}% 8,67,200 271*`, 'IPO lot size']);
  assert.match(run(table('49.74', '35.10'), FULL), /OK: .*QIB share, retail share/);
  const wrong = run(table('50.60', '34.00'), FULL);
  assert.match(wrong, /DIFFERS\s+QIB share/);
  assert.match(wrong, /DIFFERS\s+retail share/);
  assert.match(run(page(['Issue reservation', 'Retail Individual Investors (RII) At least 35.00%', 'IPO lot size']), FULL), /OK: .*retail share/);
});

test('a shown market cap has a line, and a post-issue heading with no figure proves no blank', () => {
  assert.match(run(page(['Market cap', '₹2,303.4 Cr']), 'PRICE BAND: 100 TO 106'), /NOT CHECKED\s+market cap: page shows ₹2,303\.4 Cr/);
  assert.match(run(page(['Market cap', '₹230.34 Cr']), 'PRICE BAND: 100 TO 106. MARKET CAPITALISATION (R IN MILLION) 2,303.40'), /OK: .*market cap/);
  const blankPost = page(['Promoter Holding , Post Issue (expected)', 'Post-IPO data not available yet']);
  assert.match(run(blankPost, 'PRICE BAND: 100 TO 106. Pre-Offer and post-Offer shareholding of our Promoters [.] [.]'), /NOT CHECKED\s+holding after the issue/);
  assert.match(run(blankPost, 'PRICE BAND: 100 TO 106. Post-Offer shareholding\nPromoters\nA B 57,404,226 30.37 57,404,226 26.21'), /BLANK\s+holding after the issue/);
});

// review finding W6 on PR 2508: one part of the issue is not the issue size
test('with no total row and one part unread, the issue size is compared with nothing, but still reads blank when left out', () => {
  const advert = 'PRICE BAND: 100 TO 106. AGGREGATING UP TO 3,000.00 MILLION BY OUR COMPANY (THE "FRESH ISSUE") AND AN OFFER FOR SALE OF 1,00,000 EQUITY SHARES';
  for (const shown of ['₹500.00 Cr', '₹300.00 Cr']) {
    const out = run(page(['Issue size', shown]), advert);
    assert.match(out, /NOT CHECKED\s+issue size/, shown);
    assert.doesNotMatch(out, /DIFFERS\s+issue size/, shown);
  }
  assert.match(run('Share Add to My IPOs', advert), /BLANK\s+issue size:/);
});
