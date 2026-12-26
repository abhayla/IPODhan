// Nightly page rules (row E-nightly-page-rules): a kind of wrong value already seen is caught by the nightly check.
// The values are the real ones read from ipodhan.com and its offer documents on 26 Dec 2026.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageRules } from '../lib/page-rules.mjs';
import { valueCheck, valueRows } from '../lib/page-night.mjs';

const TODAY = '2026-12-26';
const doc = (type, ...pages) => ({ type, lines: pages.flatMap((p, i) => p.split('\n').map((line) => ({ page: i + 1, line }))) });
const run = ({ detail = {}, text = '', docs = [] }) => pageRules({ detail, text, docs, today: TODAY });
const one = (rule, input) => run(input).filter((f) => f.rule === rule);
const verdicts = (rule, input) => one(rule, input).map((f) => f.verdict);

test('floor price: Mehta Hitech showed the cap as the floor of its Rs 225 to 240 band', () => {
  const detail = { ipo: { priceRangeMin: '225', priceRangeMax: '240' } };
  const table = (floor) => `## Valuation at the price band\n | At floor (₹${floor}) | At cap (₹240) | \nPrice per share | ${floor} | 240 | `;
  assert.deepEqual(verdicts('floorPrice', { detail, text: table(240) }), ['wrong']);
  assert.deepEqual(verdicts('floorPrice', { detail, text: table(225) }), ['ok']);
  assert.deepEqual(verdicts('floorPrice', { detail: { ipo: {} }, text: table(240) }), ['cannot_tell']);
  assert.deepEqual(verdicts('floorPrice', { detail, text: 'no table' }), []);
  // Matangi: Rs 163 to 172, shown "At floor (₹172)".
  assert.deepEqual(verdicts('floorPrice', { detail: { ipo: { priceRangeMin: '163' } }, text: table(172) }), ['wrong']);
});

test('peer companies: Ecofuel listed the rows of its own financial table as peers', () => {
  const peers = (...names) => ({ detail: { peerCompanies: names.map((companyName) => ({ companyName })) } });
  const [bad] = one('peerNames', peers('Total Income (₹ in Lakh)', 'Revenue from Operations (₹ in Lakhs)', 'PAT Margin (%)', 'Net Worth (₹ in Lakh) Non-GAAP Measures'));
  assert.equal(bad.verdict, 'wrong');
  assert.match(bad.shown, /Total Income.*PAT Margin/);
  assert.deepEqual(verdicts('peerNames', peers('Bajaj Finance Limited', 'Revenue Ventures Limited', 'Navneet Education')), ['ok']);
});

test('anchor amount: Social Worth showed Rs 42.43 crore for 2,37,04,912 shares at Rs 179', () => {
  const detail = { ipo: { priceRangeMax: '179' }, anchorInvestor: { totalSharesOffered: '23704912' } };
  assert.deepEqual(verdicts('anchorAmount', { detail, text: 'Anchor Portion\n₹42.43 Cr\n' }), ['wrong']);
  assert.deepEqual(verdicts('anchorAmount', { detail, text: 'Anchor Portion\n₹424.32 Cr\n' }), ['ok']);
  assert.deepEqual(verdicts('anchorAmount', { detail: { ipo: {}, anchorInvestor: {} }, text: 'Anchor Portion\n₹42.43 Cr\n' }), ['cannot_tell']);
  assert.deepEqual(verdicts('anchorAmount', { detail, text: 'Anchor Portion\nNot confirmed yet: the figure we read does not match.\n' }), []);
});

test('anchor names: a Social Worth row carried the tail of the row above, another was cut', () => {
  const list = (...names) => ({ detail: { anchorInvestor: { investorList: names.map((name) => ({ name })) } } });
  const [bad] = one('anchorNames', list('WHITEOAK CAPITAL BANKING & FINANCIAL', 'SERVICES FUND WHITEOAK CAPITAL MID CAP FUND', 'PUBLIC SECTOR PENSION INVESTMENT BOARD -'));
  assert.equal(bad.verdict, 'wrong');
  assert.match(bad.shown, /SERVICES FUND WHITEOAK.*INVESTMENT BOARD -/);
  assert.doesNotMatch(bad.shown, /BANKING & FINANCIAL;/);
  assert.deepEqual(verdicts('anchorNames', list('EDELWEISS TRUSTEESHIP CO LTD AC 1', 'INTEGRATED CORE STRATEGIES (ASIA) PTE. LTD.', 'Trust Mutual Fund', 'SANSHI FUND-I')), ['ok']);
});

const PAPTECH_COVER = `INITIAL PUBLIC OFFER OF UPTO 39,96,000 EQUITY SHARES OF FACE VALUE OF ₹10/- EACH ("EQUITY
2,04,000 EQUITY SHARES OF FACE VALUE OF ₹10 EACH, AT AN ISSUE PRICE OF ₹[●] PER EQUITY SHARE
MAKER RESERVATION PORTION I.E. ISSUE OF 37,92,000 EQUITY SHARES OF FACE VALUE OF ₹ 10 EACH, AT`;

test('face value: Paptech showed Rs 1 where the cover prints Rs 10', () => {
  const docs = [doc('RHP', PAPTECH_COVER)];
  assert.deepEqual(verdicts('faceValue', { text: 'Face value\n₹1 per share\n', docs }), ['wrong']);
  assert.deepEqual(verdicts('faceValue', { text: 'Face value\n₹10 per share\n', docs }), ['ok']);
  assert.deepEqual(verdicts('faceValue', { text: 'Face value\n₹1 per share\n' }), ['cannot_tell']);
  const two = [doc('RHP', `${PAPTECH_COVER}\nshares of face value of ₹2 each of the promoter company`)];
  assert.deepEqual(verdicts('faceValue', { text: 'Face value\n₹1 per share\n', docs: two }), ['cannot_tell']);
});

// InCred prospectus, restated cash flow statement and summary, in millions.
const INCRED = doc(
  'PROSPECTUS',
  `Revenue From operations                                   12,727.04      18,736.20      25,499.30
Net cash used in from operating activities     (19,371.18)     (8,323.98)     (26,874.42)     (28,157.45)     (13,725.55)`,
);
const cash = (a, b, c, extra = '') => `Metric | FY2024 | FY2025 | FY2026 | \nRevenue from operations (₹ Cr) | 1,272.7 | 1,873.62 | 2,549.93 | \nOperating cash flow (₹ Cr) | ${a} | ${b} | ${c} | \n${extra}`;

test('cash flow: InCred showed 5.75 and 28.1 crore for years the filing prints at -1,372.56 and -2,815.75', () => {
  const [bad] = one('cashFlow', { text: cash('5.75', '28.1', '-2,687.44'), docs: [INCRED] });
  assert.equal(bad.verdict, 'wrong');
  assert.match(bad.shown, /FY2024 5\.75.*FY2025 28\.1/);
  assert.doesNotMatch(bad.shown, /FY2026/);
  assert.deepEqual(verdicts('cashFlow', { text: cash('-1,372.56', '-2,815.75', '-2,687.44'), docs: [INCRED] }), ['ok']);
  assert.deepEqual(verdicts('cashFlow', { text: cash('5.75', '28.1', '-2,687.44') }), ['cannot_tell']);
});

test('cash flow: a figure left in millions beside revenue in crore is a unit fault', () => {
  const [bad] = one('cashFlow', { text: cash('-13,725.55', '-2,815.75', '-2,687.44'), docs: [INCRED] });
  assert.equal(bad.verdict, 'wrong');
  assert.match(bad.note, /unit/);
});

test('officer name: a job title stored inside the name', () => {
  const officer = (complianceOfficer) => ({ detail: { ipoDetails: { complianceOfficer } } });
  assert.deepEqual(verdicts('officerName', officer('Pankaj Ochani, Company Secretary and Compliance Officer')), ['wrong']);
  assert.deepEqual(verdicts('officerName', officer('Chetan Agarwal')), ['ok']);
});

test('RHP date: the filed date differs from the date on the cover', () => {
  const cover = `RED HERRING PROSPECTUS\nDated: December 4, 2026\nPlease read Section 32 of the Companies Act, 2013`;
  const at = (filingDate) => ({ detail: { documents: [{ type: 'RHP', isActive: true, filingDate }] }, docs: [doc('RHP', cover)] });
  assert.deepEqual(verdicts('rhpDate', at('2026-12-08')), ['wrong']);
  assert.deepEqual(verdicts('rhpDate', at('2026-12-04')), ['ok']);
  // Matangi: a certificate date on a page that also names Section 32 is not the cover date.
  const body = 'RED HERRING PROSPECTUS\nSection 32 of the Companies Act\ncertificate of incorporation dated October 4, 2012 issued';
  assert.deepEqual(verdicts('rhpDate', { ...at('2026-12-04'), docs: [doc('RHP', body)] }), ['cannot_tell']);
  assert.deepEqual(verdicts('rhpDate', { ...at('2026-12-04'), docs: [doc('RHP', 'dated July 26, 2019 with respect to Bids')] }), ['cannot_tell']);
});

test('net asset value: the figure before the bonus issue', () => {
  const docs = [doc('RHP', 'bonus issue in the ratio of 3:1\nNet Asset Value per Equity Share (in ₹)    160.00    212.40')];
  const text = (v) => `Net asset value per share | ${v} |`;
  assert.deepEqual(verdicts('navAfterBonus', { text: text('212.40'), docs: [doc('RHP', 'bonus issue in the ratio of 3:1\nNet Asset Value per Equity Share    53.10')] }), ['wrong']);
  assert.deepEqual(verdicts('navAfterBonus', { text: text('160.00'), docs }), ['ok']);
  assert.deepEqual(verdicts('navAfterBonus', { text: text('99.00'), docs }), ['cannot_tell']);
  assert.deepEqual(verdicts('navAfterBonus', { text: text('160.00'), docs: [doc('RHP', 'no bonus here')] }), []);
});

test('firm names: two firms joined, or one misspelt against the offer document', () => {
  const docs = [doc('RHP', 'BOOK RUNNING LEAD MANAGER\nBeeline Capital Advisors Private Limited\nRegistrar: KFin Technologies Limited')];
  const firms = (...leadManagers) => ({ detail: { ipo: { leadManagers } }, docs });
  assert.deepEqual(verdicts('firmNames', firms('Beeline Capital Advisors Private Limited')), ['ok']);
  assert.match(one('firmNames', firms('Axis Capital Limited JM Financial Limited'))[0].note, /joined/);
  assert.match(one('firmNames', firms('Beline Capital Advisors Private Limited'))[0].note, /misspelt/);
  assert.deepEqual(verdicts('firmNames', firms('Some Other Advisors Limited')), ['cannot_tell']);
  assert.deepEqual(verdicts('firmNames', firms('Beeline Capital Advisors Pvt. Ltd. (formerly Beeline Broking Limited)')), ['ok']);
});

test('market cap below issue size is impossible (Aastha Spintex: Rs 60.03 against 170 crore)', () => {
  const tiles = (cap) => `Market cap\n₹${cap} Cr\nIssue size\n₹170 Cr\n`;
  assert.deepEqual(verdicts('marketCap', { text: tiles('60.03') }), ['wrong']);
  assert.deepEqual(verdicts('marketCap', { text: tiles('600.30') }), ['ok']);
  assert.deepEqual(verdicts('marketCap', { text: 'Market cap\nNot available yet\nIssue size\n₹170 Cr\n' }), []);
});

test('registrar contact: the page number differs from the one the offer document prints', () => {
  const docs = [doc('RHP', 'REGISTRAR TO THE OFFER\nMUFG Intime India Private Limited\nTel: +91 810 811 4949\nE-mail: fibe.ipo@in.mpms.mufg.com')];
  const page = (contact) => ({ text: `## Registrar contact\nMUFG Intime India Private Limited\n${contact}\n## Registrar to the issue\n`, docs });
  assert.deepEqual(verdicts('registrarContact', page('Phone: +91 22 4918 6000')), ['wrong']);
  assert.deepEqual(verdicts('registrarContact', page('Phone: +91 810 811 4949')), ['ok']);
  assert.deepEqual(verdicts('registrarContact', { ...page('Phone: +91 22 4918 6000'), docs: [doc('RHP', 'nothing about them')] }), ['cannot_tell']);
});

test('a part year shown under a full-year heading, or without its months', () => {
  assert.deepEqual(verdicts('partYear', { text: 'Metric | FY2025 | FY2026 | FY2027 | ' }), ['wrong']);
  assert.deepEqual(verdicts('partYear', { text: 'Metric | FY2026 | 30 Sep 2026 | ' }), ['wrong']);
  assert.deepEqual(verdicts('partYear', { text: 'Metric | FY24 | FY26 | 3M Jun 2026 | ' }), ['ok']);
});

test('a rule that throws is reported as failed to run, never as passed, and the other rules still run', () => {
  const detail = { anchorInvestor: { investorList: 'not a list' }, ipoDetails: { complianceOfficer: 'Chetan Agarwal' } };
  const found = run({ detail });
  const [failed] = found.filter((f) => f.rule === 'anchorNames');
  assert.equal(failed.verdict, 'failed');
  assert.match(failed.note, /rule failed to run/);
  assert.deepEqual(found.filter((f) => f.rule === 'officerName').map((f) => f.verdict), ['ok']);
  const checked = valueCheck({ summary: {}, rows: [], pageRules: [{ slug: 'a', ...failed }] });
  assert.equal(checked.state, 'checked');
  assert.deepEqual(checked.pageRules.anchorNames, { wrong: 0, cannot_tell: 0, failed: 1 });
  const [row] = valueRows([], checked);
  assert.equal(row.id, 'E-npc-value-rule-anchorNames-failed');
  assert.match(row.title, /rule failed to run/);
});

test('a rule finding becomes a tracker row the night it first appears', () => {
  const report = (pageRulesFound) => ({ summary: { comparedIpos: 1 }, rows: [], pageRules: pageRulesFound });
  const found = [{ slug: 'paptech-corp-ltd', rule: 'faceValue', verdict: 'wrong', shown: '1', note: 'cover prints 10' }, { slug: 'x', rule: 'faceValue', verdict: 'cannot_tell' }];
  const checked = valueCheck(report(found));
  assert.deepEqual(valueRows([], checked).map((r) => [r.id, r.newIpos]), [['E-npc-value-rule-faceValue-wrong', ['paptech-corp-ltd']]]);
  assert.deepEqual(checked.pageRules.faceValue, { wrong: 1, cannot_tell: 1, failed: 0 });
});
