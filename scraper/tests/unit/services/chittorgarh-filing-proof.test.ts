import { describe, expect, it } from 'vitest';
import { profitProven, promotersProven, shareCountProven } from '../../../src/services/chittorgarh-filing-proof.js';
import { planIssueStructureFill } from '../../../src/services/chittorgarh-issue-structure-plan.js';
import { planOfferFill } from '../../../src/services/chittorgarh-offer-plan.js';

/** Lines copied from real RHPs (24 Dec 2026 captures), trimmed to the header and the rows under test. */
const POLO = `SUMMARY OF RESTATED CONSOLIDATED STATEMENT OF PROFIT AND LOSS
(in ₹ million, except for share data and if otherwise stated)
For the three months For the Year For the Year For the Year
Particulars ended June 30, 2026 ended March 31, ended March 31, ended March 31,
2026 2025 2024
Income
Total Income 403.93 1,371.43 1,236.17 967.74
Restated Profit/(loss) after tax 95.75 216.73 220.88 120.04`;

const META = `RESTATED STATEMENT OF PROFIT AND LOSS
(₹ in Lakhs)
Particulars 30.06.2026 31.03.2026 31.03.2025 31.03.2024
XI. Net Profit / (Loss) after Tax for the Period 135.88 416.17 122.71 10.17
Profit After Tax as per Restated 135.88 416.17 122.71 10.17`;

/** A two-kind header: the part-year and its twin, then the full years. */
const INCRED = `SUMMARY OF RESTATED CONSOLIDATED STATEMENT OF PROFIT AND LOSS
(₹ in million, unless otherwise stated)
Particulars For the period ended September 30, For the year ended March 31,
2026 2025 2026 2025 2024
Profit for the period/year 3,204.98 1,937.93 4,157.32 3,731.50 3,090.39`;

/** The column head wraps so that no column can be read back (Carlsberg, 24 Dec 2026). */
const WRAPPED = `SUMMARY OF RESTATED CONSOLIDATED STATEMENT OF PROFIT AND LOSS
(in ₹ million, except as otherwise stated)
Particulars For the six For the six For the fiscal For the fiscal For the fiscal
month period month period ended March ended March ended March
ended ended 31, 2026 31, 2025 31, 2024
September 30, September 30,
2026 2025
Restated profit for the period/year (VII + VIII = IX) 3,063.87 2,907.58 5,345.07 4,379.43 3,210.25`;

const SERIES = [
  { periodEnd: '2026-09-30', crore: 306.39 },
  { periodEnd: '2026-03-31', crore: 534.51 },
  { periodEnd: '2025-03-31', crore: 437.94 },
  { periodEnd: '2024-03-31', crore: 321.03 },
];

describe('profitProven on real layout faults', () => {
  it('proves a row under a wrapped head only when every period stands on it in order', () => {
    expect(profitProven([WRAPPED], '2026-03-31', 534.51, SERIES)).toBe(true);
    expect(profitProven([WRAPPED], '2026-03-31', 534.51)).toBe(false);
    const swapped = SERIES.map((s, i) => (i === 1 ? { ...s, crore: 437.94 } : i === 2 ? { ...s, crore: 534.51 } : s));
    expect(profitProven([WRAPPED], '2026-03-31', 437.94, swapped)).toBe(false);
    expect(profitProven([WRAPPED], '2026-03-31', 534.51, SERIES.slice(0, 2))).toBe(false);
  });

  it('refuses a wrapped head whose years or months are not the page\'s (R-gate-2 B2)', () => {
    const older = WRAPPED.replace(/2025/g, '2023').replace('31, 2026', '31, 2025').replace('31, 2024', '31, 2024');
    expect(profitProven([older], '2026-03-31', 534.51, SERIES)).toBe(false);
    const june = WRAPPED.replace(/September/g, 'June');
    expect(profitProven([june], '2026-03-31', 534.51, SERIES)).toBe(false);
  });

  it('lets a full profit row that disagrees block the figure, and ignores a continuing-operations row (B1)', () => {
    const other = `${WRAPPED}\nProfit(Loss) for the Period 3,000.00 2,907.58 5,000.00 4,379.43 3,210.25`;
    expect(profitProven([other], '2026-03-31', 534.51, SERIES)).toBe(false);
    const part = WRAPPED.replace('Restated profit for the period/year (VII + VIII = IX)', 'Profit for the period from continuing operations');
    expect(profitProven([part], '2026-03-31', 534.51, SERIES)).toBe(false);
  });

  it('reads a number the text layer split after its leading digit', () => {
    const split = INCRED.replace('3,204.98 1,937.93', '3 ,204.98 1 ,937.93').replace('4,157.32', '4 ,157.32');
    expect(profitProven([split], '2026-03-31', 415.73)).toBe(true);
    // "3 204.98" is a note number and a figure, or one figure: that column is unproven, the others are not.
    const either = INCRED.replace('3,204.98', '3 204.98');
    expect(profitProven([either], '2026-09-30', 320.5)).toBe(false);
    expect(profitProven([either], '2026-09-30', 20.5)).toBe(false);
    expect(profitProven([either], '2025-09-30', 193.79)).toBe(true);
  });

  it('refuses a statement title met far down a page, as in a note on an associate', () => {
    const note = `Notes to the restated financial information\n${'text\n'.repeat(12)}${POLO}`;
    expect(profitProven([note], '2026-03-31', 21.67)).toBe(false);
  });

  it('does not read the unrestated books of a restatement note', () => {
    const page = `${POLO}\nProfit after tax as per previous GAAP 1.00 2.00 3.00 4.00`;
    expect(profitProven([page], '2026-03-31', 21.67)).toBe(true);
  });
});

describe('profitProven', () => {
  it("takes the row's own year column, in the filing's unit", () => {
    expect(profitProven([POLO], '2026-03-31', 21.67)).toBe(true);
    expect(profitProven([POLO], '2026-06-30', 9.58)).toBe(true);
    expect(profitProven([INCRED], '2025-09-30', 193.79)).toBe(true);
    expect(profitProven([INCRED], '2024-03-31', 309.04)).toBe(true);
  });

  it('refuses the neighbouring column', () => {
    expect(profitProven([POLO], '2025-03-31', 21.67)).toBe(false);
    expect(profitProven([INCRED], '2026-09-30', 415.73)).toBe(false);
  });

  it('refuses the figures Chittorgarh got wrong (Meta Tech 4.18 and 1.24)', () => {
    expect(profitProven([META], '2026-03-31', 4.18)).toBe(false);
    expect(profitProven([META], '2025-03-31', 1.24)).toBe(false);
  });

  it('refuses a page that is not the restated statement, such as a subsidiary table', () => {
    expect(profitProven([POLO.replace('SUMMARY OF RESTATED CONSOLIDATED STATEMENT OF PROFIT AND LOSS', 'OUR SUBSIDIARIES')], '2026-03-31', 21.67)).toBe(false);
  });

  it('refuses a header it cannot pair with the columns, and two units on a page', () => {
    const wrapped = POLO.replace('2026 2025 2024\n', '2026 2024 2025\n');
    expect(profitProven([wrapped], '2026-03-31', 21.67)).toBe(false);
    expect(profitProven([`${POLO}\n(Amount in ₹ lakhs)`], '2026-03-31', 21.67)).toBe(false);
  });

  it('refuses when two statement pages disagree', () => {
    expect(profitProven([POLO, POLO.replace('216.73', '216.93')], '2026-03-31', 21.67)).toBe(false);
  });

  it('proves nothing without filing text', () => {
    expect(profitProven([], '2026-03-31', 21.67)).toBe(false);
  });
});

describe('shareCountProven', () => {
  const offer = `Equity Shares outstanding prior to the Offer 671,061,002 Equity Shares of face value ₹ 10 each
(as on the date of the Red Herring Prospectus)
Equity Shares outstanding after the Offer Up to [●] Equity Shares of face value ₹ 10 each`;

  it("takes the number on the field's own row", () => {
    expect(shareCountProven([offer], 'sharesPreIssue', 671061002)).toBe(true);
  });

  it('refuses another number, another row and a count still to be priced', () => {
    expect(shareCountProven([offer], 'sharesPreIssue', 671061003)).toBe(false);
    expect(shareCountProven([offer], 'sharesPostIssue', 671061002)).toBe(false);
    expect(shareCountProven([offer], 'sharesPostIssue', 728808943)).toBe(false);
  });

  const marketMaker = `THE “OFFER”) OUT OF WHICH 1,50,400 EQUITY SHARES OF FACE VALUE OF ₹10 EACH, AT AN OFFER PRICE OF ₹ [●] PER EQUITY SHARE FOR CASH, AGGREGATING ₹[●] LAKHS WILL BE
RESERVED FOR SUBSCRIPTION BY THE MARKET MAKER TO THE OFFER (THE “MARKET MAKER RESERVATION PORTION”). THE PUBLIC OFFER LESS MARKET MAKER RESERVATION
PORTION I.E., NET OFFER OF 28,49,600 EQUITY SHARES OF FACE VALUE OF ₹10 EACH`;

  it("reads the market maker's count from the sentence, not the net offer beside it", () => {
    expect(shareCountProven([marketMaker], 'marketMakerShares', 150400)).toBe(true);
    expect(shareCountProven([marketMaker], 'marketMakerShares', 2849600)).toBe(false);
    expect(shareCountProven([marketMaker], 'marketMakerShares', 126400)).toBe(false);
  });
});

describe('cover layouts', () => {
  const cover = (list: string) => [`${list}\nDETAILS OF THE ISSUE TO THE PUBLIC`];

  it('keeps a company name that holds "and" whole, and reads a name the page spaces differently', () => {
    const pages = cover('OUR PROMOTERS: MOHIT GUPTA, MANJU GUPTA AND VANDANA RUBBER AND CHEMICALS PRIVATE\nLIMITED');
    expect(promotersProven(pages, ['Mohit Gupta', 'Manju Gupta', 'Vandana Rubber & Chemicals Pvt.Ltd.'])).toBe(true);
    expect(promotersProven(pages, ['Mohit Gupta', 'Vandana Rubber & Chemicals Pvt.Ltd.'])).toBe(false);
    expect(promotersProven(cover('OUR PROMOTERS: JASWANTSINGH SARNA'), ['Jaswant Singh Sarna'])).toBe(true);
  });

  it('takes no name that leaves an initial or half a word over (W3), nor a list that goes on after the address (W4)', () => {
    expect(promotersProven(cover('OUR PROMOTERS: V RAMESH'), ['Ramesh'])).toBe(false);
    expect(promotersProven(cover('OUR PROMOTERS: VIVEK SHAH'), ['Vek Shah'])).toBe(false);
    expect(promotersProven(cover('OUR PROMOTERS: A VORA, B VORA AND C VORA\nGhatkopar East, Mumbai,\nAND D VORA'), ['A Vora', 'B Vora', 'C Vora'])).toBe(false);
  });

  it('stops at an address once the list has reached its last name, and only then', () => {
    const names = ['A Vora', 'B Vora', 'C Vora'];
    expect(promotersProven(cover('PROMOTERS OF OUR COMPANY: A VORA, B VORA AND C VORA\nGhatkopar East, Mumbai,\nMaharashtra, India, 400075'), names)).toBe(true);
    expect(promotersProven(cover('PROMOTERS OF OUR COMPANY: A VORA, B VORA,\nGhatkopar East, Mumbai,\nC VORA AND D VORA'), names.slice(0, 2))).toBe(false);
  });
});

describe('promotersProven', () => {
  const cover = `PROMOTERS OF OUR COMPANY: MR. PANKAJ CHANDRAKANT MISHRA, MS. DEVYANI PANKAJ MISHRA AND MR. CHANDRAKANT
RAMSWAROOP MISHRA
DETAILS OF THE ISSUE`;
  const names = ['Pankaj Chandrakant Mishra', 'Devyani Pankaj Mishra', 'Chandrakant Ramswaroop Mishra'];

  it('accepts the whole list, across a wrapped line and company suffixes', () => {
    expect(promotersProven([cover], names)).toBe(true);
    expect(promotersProven(['PROMOTERS OF OUR COMPANY\nMr. Ajay Agarwal, A J Cans Private Limited\nDETAILS OF THE ISSUE'], ['Ajay Agarwal', 'A J Cans Pvt.Ltd.'])).toBe(true);
  });

  it('refuses a short list (Shreyas), a misspelling (Krishna) and a name too many', () => {
    expect(promotersProven([cover], names.slice(0, 1))).toBe(false);
    expect(promotersProven([cover], [...names.slice(0, 2), 'Chandrakant Ramswarup Mishra'])).toBe(false);
    expect(promotersProven([cover], [...names, 'Another Person'])).toBe(false);
  });

  it('refuses a list whose end it cannot find', () => {
    expect(promotersProven([cover.replace('DETAILS OF THE ISSUE', 'Some other sentence')], names)).toBe(false);
  });
});

describe('the fill writes a held-back figure only with the filing behind it (D104)', () => {
  const names = ['Asha Mehta', 'Ravi Mehta'];
  const cover = ['OUR PROMOTERS: ASHA MEHTA AND RAVI MEHTA\nDETAILS OF THE ISSUE'];
  const blank = { employeeDiscount: null, promoters: [] as string[], priceUpper: null, marks: {} };

  it('promoter names', () => {
    expect(planOfferFill({ employeeDiscount: null, promoters: names }, blank)).toEqual({});
    expect(planOfferFill({ employeeDiscount: null, promoters: names }, blank, cover)).toEqual({ promoters: names });
    expect(planOfferFill({ employeeDiscount: null, promoters: names.slice(0, 1) }, blank, cover)).toEqual({});
    // Ours, and the filing prints it: kept although the page now lists something the filing does not.
    const own = { ...blank, promoters: names, marks: { promoters: 'Asha Mehta; Ravi Mehta' } };
    expect(planOfferFill({ employeeDiscount: null, promoters: ['Someone Else'] }, own, cover)).toEqual({});
  });

  const pages = ['Equity Shares outstanding prior to the Issue 1,23,45,000 Equity Shares'];
  const source = {
    totalShares: null, freshShares: null, ofsShares: null, sharesPreIssue: 12345000, sharesPostIssue: 15000000,
    reservation: [], marketMakerName: null, marketMakerShares: null, refundDate: null, creditDate: null, websites: [], objectAmounts: [], refused: [],
  };
  const stored = (details: Record<string, unknown> | null) => ({
    ipos: { objectives: null, companyName: 'X Ltd', companyWebsite: null }, details, valuation: null, reservation: [],
  });

  it('a share count, one column at a time', () => {
    const p = planIssueStructureFill(source, stored(null), () => undefined, undefined, pages);
    expect(p.ipo_details).toMatchObject({ sharesPreIssue: 12345000 });
    expect(p.ipo_details).not.toHaveProperty('sharesPostIssue');
  });

  it("keeps this job's own proven count and takes back an unproven one", () => {
    const mine = (_t: string, f: string) => (f === 'sharesPreIssue' ? '12345000' : f === 'sharesPostIssue' ? '15000000' : undefined);
    const p = planIssueStructureFill(source, stored({ sharesPreIssue: 12345000, sharesPostIssue: 15000000 }), mine, undefined, pages);
    expect(p.ipo_details).not.toHaveProperty('sharesPreIssue');
    expect(p.ipo_details).toMatchObject({ sharesPostIssue: null });
  });

  it("never replaces another writer's count", () => {
    const p = planIssueStructureFill(source, stored({ sharesPreIssue: 999999 }), () => undefined, undefined, pages);
    expect(p.ipo_details).not.toHaveProperty('sharesPreIssue');
  });
});
