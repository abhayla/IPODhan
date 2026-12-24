import { describe, expect, it } from 'vitest';
import { checkFieldCell } from './field-cell';
import { checkNewFieldValue } from './new-field-contract';
import { gateNewFields } from './new-field-gate';
import { newField } from './new-field-registry';
import { checkAnchor, checkObjectives, checkSubscription, newFieldContext } from './new-field-checks';
import type { NewFieldContext } from './new-field-checks';
import { rankTiers } from './rank-rules/rank-rule-lookup';
import { SEED_RANK_RULES } from './rank-rules/rank-rule-seed';
import { checkSourceRow } from './source-row';
import { evaluateWrite, gateWrite, getShadowCounters, resetShadowCounters } from './write-gate';
import { resolveWinners, type WinnerSourceRow } from './winner';

const codes = (key: string, value: unknown, ctx: NewFieldContext = {}) => checkNewFieldValue(newField(key)!, value, ctx).map((i) => i.code);
const holder = (holderClass: string, pctPre: number, pctPost: number) => ({ holderClass, pctPre, pctPost });

describe('contract and write checks of the new fields (D53, D62)', () => {
  // Figures of the approved mockup: Harit Industries (SME, book built).
  it('refuses a wrong shape', () => {
    expect(codes('kpis', 'ROE 10%')).toEqual(['CONTRACT_SHAPE']);
    expect(codes('kpis', [{ name: 'ROE', periodLabel: 'Aug 2026', value: 'ten', unit: 'PERCENT' }])).toEqual(['CONTRACT_SHAPE']);
    expect(codes('shares_pre_issue', -1)).toEqual(['CONTRACT_SHAPE']);
  });
  it('subscription: times must be bids over offered, a fall is noted, and never come from Chittorgarh after an exchange', () => {
    const qib = { category: 'QIB', times: 19, sharesBid: 1_026_000, sharesOffered: 54_000 };
    expect(codes('subscription', [qib])).toEqual([]);
    expect(codes('subscription', [{ ...qib, times: 91 }])).toEqual(['TIMES_NOT_BIDS_OVER_OFFERED']);
    expect(codes('subscription', [qib], { previousTimes: { QIB: 20 } })).toEqual(['FIGURE_WENT_DOWN']);
    expect(codes('subscription', [qib], { sourceType: 'CHITTORGARH', exchangeReadingExists: true })).toEqual(['AGGREGATOR_AFTER_EXCHANGE']);
  });
  it('refund and credit dates keep close < allotment <= refund <= credit < listing', () => {
    const ctx = { closeDate: '2026-12-21', allotmentDate: '2026-12-22', refundDate: '2026-12-23', listingDate: '2026-12-24' };
    expect(codes('credit_date', '2026-12-23', ctx)).toEqual([]);
    expect(codes('credit_date', '2026-12-22', ctx)).toEqual(['DATE_ORDER']);
    expect(codes('refund_date', '2026-12-24', ctx)).toEqual(['DATE_ORDER']);
  });
  it('sums: reservation, shareholding, objects, sellers, shares and issue size', () => {
    const cats = [{ category: 'QIB', shares: 54_000 }, { category: 'NII', shares: 1_384_800 }, { category: 'RETAIL', shares: 4_101_600 }];
    expect(codes('reservation', cats, { offerShares: 5_540_400, lotSize: 1200 })).toEqual([]);
    expect(codes('reservation', cats, { offerShares: 5_833_200, lotSize: 1200 })).toEqual(['RESERVATION_NOT_SUM']);
    expect(codes('shareholding', [holder('Promoter', 94.57, 67.88), holder('Public', 5.43, 32.12)])).toEqual([]);
    expect(codes('shareholding', [holder('Promoter', 94.57, 67.88)])).toEqual(['PCT_NOT_100', 'PCT_NOT_100']);
    expect(codes('objectives', [{ sno: 1, description: 'Repay loans', amount: 48.78 }], { freshIssueInr: 700_000_000 })).toEqual([]);
    expect(codes('objectives', [{ sno: 1, description: 'Repay loans', amount: 80 }], { freshIssueInr: 700_000_000 })).toEqual(['OBJECTS_ABOVE_FRESH']);
    expect(codes('selling_shareholders', [{ name: 'A Seller', sharesOffered: 200 }], { ofsShares: 100 })).toEqual(['SELLERS_ABOVE_OFS']);
    expect(codes('shares_post_issue', 20_665_200, { sharesPreIssue: 14_832_000, freshShares: 5_833_200 })).toEqual([]);
    expect(codes('shares_post_issue', 20_665_200, { sharesPreIssue: 14_832_000, freshShares: 5_000_000 })).toEqual(['POST_NOT_PRE_PLUS_FRESH']);
    const size = { priceMax: 120, issueSizeInr: 700_000_000, lotSize: 1200 };
    expect(codes('issue_size_shares', { total: 5_833_200 }, size)).toEqual([]);
    expect(codes('issue_size_shares', { total: 583_320 }, size)).toEqual(['SHARES_X_BAND_NOT_SIZE']);
  });
  it('market maker, website, employee discount, price block', () => {
    expect(codes('market_maker_shares', 292_800, { segment: 'SME', offerShares: 5_833_200 })).toEqual([]);
    expect(codes('market_maker_shares', 292_800, { segment: 'MAINBOARD' })).toEqual(['MAINBOARD_HAS_NO_MARKET_MAKER']);
    expect(codes('company_website', 'https://www.haritindustries.com')).toEqual([]);
    expect(codes('company_website', 'https://www.chittorgarh.com/ipo/x')).toEqual(['NOT_THE_COMPANY_SITE']);
    expect(codes('company_website', 'haritindustries.com')).toEqual(['NOT_HTTPS_URL']);
    expect(codes('employee_discount', 9, { priceMin: 114 })).toEqual([]);
    expect(codes('employee_discount', 120, { priceMin: 114 })).toEqual(['DISCOUNT_NOT_BELOW_PRICE']);
    expect(codes('price_block', { dayLowPrice: 74, dayHighPrice: 86, sinceListingLowPrice: 80, sinceListingHighPrice: 102 })).toEqual(['LOW_ABOVE_HIGH']);
  });
});

describe('list cells (D55)', () => {
  const items = [{ name: 'PAT margin', periodLabel: 'Mar 2026', value: 10.06, unit: 'PERCENT', quote: 'PAT margin 10.06', page: 101 }];
  it('each item needs its quote, page and quoted value', () => {
    expect(checkFieldCell('kpis', { status: 'STATED', items })).toBeNull();
    expect(checkFieldCell('kpis', { status: 'STATED', items: [{ ...items[0], page: undefined }] })?.code).toBe('STATED_LOCATION_MISSING');
    expect(checkFieldCell('kpis', { status: 'STATED', items: [{ ...items[0], value: 100.6 }] })?.code).toBe('VALUE_NOT_IN_QUOTE');
    expect(checkFieldCell('kpis', { status: 'NOT_PRINTED', items })?.code).toBe('NON_STATED_HAS_VALUE');
  });
  it('a source row runs the contract and the write check, and keeps the items', () => {
    const row = { ipoId: '00000000-0000-4000-8000-000000000001', sourceType: 'RHP', link: 'https://x.example/rhp.pdf', publishedDate: '2026-12-10', fingerprint: 'abc', readAt: '2026-12-10T10:00:00Z' };
    const ok = checkSourceRow({ ...row, fields: { kpis: { status: 'STATED', items } } });
    expect(ok.ok && ok.row.fields.kpis.items).toHaveLength(1);
    const twice = checkSourceRow({ ...row, fields: { kpis: { status: 'STATED', items: [...items, ...items] } } });
    expect('issues' in twice ? twice.issues.map((i) => i.code) : []).toEqual(['WRITE_CHECK']);
  });
  it('a web list is located by the row link and read time (D48)', () => {
    const nse = checkSourceRow({ ipoId: '00000000-0000-4000-8000-000000000001', sourceType: 'NSE', link: 'https://www.nseindia.com/x', dateUnknown: true, readAt: '2026-12-18T12:00:00Z', fields: { subscription: { status: 'STATED', items: [{ category: 'TOTAL', times: 1.63 }] } } });
    expect(nse.ok).toBe(true);
  });
});

describe('source rows use their own values (review R-2028-1)', () => {
  const base = { ipoId: '00000000-0000-4000-8000-000000000001', sourceType: 'RHP', link: 'https://x.example/rhp.pdf', publishedDate: '2026-12-10', fingerprint: 'abc', readAt: '2026-12-10T10:00:00Z' };
  const cell = (value: unknown, quote: string) => ({ status: 'STATED', value, quote, page: 1 });
  const codesOf = (fields: Record<string, unknown>) => {
    const out = checkSourceRow({ ...base, fields });
    return 'issues' in out ? out.issues.map((i) => i.code) : [];
  };
  it('accepts issue size in shares when every stated part is quoted', () => {
    const quote = 'Issue of 58,33,200 shares: fresh 58,33,200';
    expect(codesOf({ issue_size_shares: cell({ total: 5833200, fresh: 5833200 }, quote) })).toEqual([]);
    expect(codesOf({ issue_size_shares: cell({ total: 5833200, fresh: 5000000 }, quote) })).toEqual(['VALUE_NOT_IN_QUOTE']);
  });
  it('reads a bracketed figure as a loss, and never a plain figure as one', () => {
    const fin = (pat: number, quote: string) => checkFieldCell('financials', { status: 'STATED', items: [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'LAKH', pat, quote, page: 9 }] });
    expect(fin(-12.5, 'Profit after tax (12.50)')).toBeNull();
    expect(fin(-12.5, 'Profit after tax -12.50')).toBeNull();
    expect(fin(-12.5, 'Profit after tax 12.50')?.code).toBe('VALUE_NOT_IN_QUOTE');
  });
  it('checks date order against the dates of the same row', () => {
    const fields = { allotment_date: cell('2026-12-22', 'Allotment 22 December 2026'), credit_of_shares_date: cell('2026-12-23', 'Credit 23 December 2026') };
    expect(codesOf({ ...fields, credit_date: cell('2026-12-21', 'Credit 21 December 2026') })).toEqual(['WRITE_CHECK']);
    expect(codesOf({ ...fields, credit_date: fields.credit_of_shares_date })).toEqual([]);
  });
  it('returns FLAG findings with an accepted row', () => {
    const items = [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'LAKH', netWorth: 200, totalAssets: 100, quote: 'assets 100 net worth 200', page: 9 }];
    const out = checkSourceRow({ ...base, fields: { financials: { status: 'STATED', items } } });
    expect('flags' in out && out.flags?.map((f) => f.code)).toEqual(['WRITE_CHECK']);
  });
  it('stores consolidated or standalone and total liabilities, and checks the balance sheet (E-W-basis-liabilities)', () => {
    const run = (extra: Record<string, unknown>) => {
      const items = [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'LAKH', netWorth: 60, totalAssets: 100, quote: '100 60 40 30', page: 9, ...extra }];
      return checkSourceRow({ ...base, fields: { financials: { status: 'STATED', items } } });
    };
    const flags = (extra: Record<string, unknown>) => { const out = run(extra); return 'ok' in out && out.ok ? ((out as { flags?: { message: string }[] }).flags?.map((f) => f.message) ?? []) : out; };
    expect(flags({ isConsolidated: true, totalLiabilities: 40 })).toEqual([]);
    // Short of assets is allowed (non-controlling interest); over assets is not.
    expect(flags({ totalLiabilities: 30 })).toEqual([]);
    expect(JSON.stringify(flags({ totalLiabilities: 100 }))).toContain('liabilities 100 + net worth 60 above assets 100');
    expect(JSON.stringify(run({ basis: 'STANDALONE', isConsolidated: true }))).toContain('standalone row marked consolidated');
  });
  it('the company website ranks the documents above the exchange pages (spec row 14)', () => {
    expect(rankTiers(SEED_RANK_RULES, 'NSE_MAINBOARD', 'company_website').map((t) => t.join('+'))).toEqual(['CORRIGENDUM+ADDENDUM', 'RHP', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'LEGACY']);
  });
});

describe('rank rows (D52, D59)', () => {
  const tiers = (field: string) => rankTiers(SEED_RANK_RULES, 'BSE_MAINBOARD', field);
  it('document figures rank Chittorgarh last and never an exchange (D94)', () => {
    for (const field of ['financials', 'shareholding', 'kpis', 'objectives', 'reservation', 'shares_pre_issue', 'shares_post_issue']) {
      const flat = tiers(field).flat();
      expect(flat.slice(-2)).toEqual(['CHITTORGARH', 'LEGACY']);
      expect(flat).not.toContain('BSE');
    }
    expect(tiers('market_maker_name').flat().slice(-2)).toEqual(['CHITTORGARH', 'LEGACY']);
  });
  it('written text never ranks Chittorgarh (D94: copyright)', () => {
    for (const field of ['company_description', 'competitive_strengths']) {
      expect(tiers(field).flat()).not.toContain('CHITTORGARH');
    }
  });
  it('subscription: own exchange, other exchange, Chittorgarh', () => {
    expect(tiers('subscription')).toEqual([['BSE'], ['NSE'], ['CHITTORGARH'], ['LEGACY']]);
    expect(rankTiers(SEED_RANK_RULES, 'NSE_SME', 'subscription')).toEqual([['NSE'], ['CHITTORGARH'], ['LEGACY']]);
  });
  it('a narrowed size-group field does not disturb the linked size decision (D16)', () => {
    const cell = (value: unknown) => ({ status: 'STATED' as const, value });
    const rows: WinnerSourceRow[] = [
      { id: 'bse', sourceType: 'BSE', publishedDate: '2026-12-10', fields: { issue_size: cell(700_000_000) } },
      { id: 'rhp', sourceType: 'RHP', publishedDate: '2026-12-01', fields: { shares_pre_issue: cell(14_832_000), reservation: { status: 'STATED', items: [{ category: 'QIB', shares: 54_000 }] } } },
    ];
    const out = resolveWinners({ snapshot: SEED_RANK_RULES, ruleSet: 'BSE_MAINBOARD', rows, rules: { segment: 'MAINBOARD', limits: [], today: '2026-12-22' } });
    const by = Object.fromEntries(out.winners.map((w) => [w.field, w.outcome === 'WON' ? w.sourceRowId : w.outcome]));
    expect(by).toEqual({ issue_size: 'bse', shares_pre_issue: 'rhp', reservation: 'rhp' });
  });
});

describe('the gate, shadow only (spec 1a, 1e)', () => {
  it('counts a contract finding and never refuses it, even on an enforced door', () => {
    resetShadowCounters();
    const write = { door: 'data-persister.upsertIPO', source: 'CHITTORGARH', fields: { companyWebsite: 'http://www.nseindia.com' }, provenance: { sourceUrl: 'https://x.example/p', fetchedAt: new Date('2026-12-22T00:00:00Z') } };
    expect(evaluateWrite(write).wouldRefuse).toBe(false);
    expect(gateWrite(write, { WRITE_GATE_ENFORCE_MAIN_MERGE: 'enforce' }).refused).toBe(false);
    expect(getShadowCounters()['data-persister.upsertIPO|CHITTORGARH']).toMatchObject({ wouldRefuse: 0, contractByCode: { NOT_HTTPS_URL: 1 } });
    resetShadowCounters();
  });
});

describe('gateNewFields: one verdict per field, child tables included, shadow only', () => {
  const cell = (value: unknown, quote: string) => ({ status: 'STATED' as const, value, quote, page: 1 });
  const items = (list: Record<string, unknown>[]) => ({ status: 'STATED' as const, items: list });
  const run = (cells: Parameters<typeof gateNewFields>[0]['cells'], context = {}) =>
    gateNewFields({ door: 'filing-persister.newFields', source: 'RHP', cells, context, today: '2026-12-22' });

  it('a bad field does not refuse the others, and types are checked', () => {
    resetShadowCounters();
    const out = run({
      kpis: items([{ name: 'ROE', periodLabel: 'Mar 2026', value: 27.42, unit: 'PERCENT', quote: 'ROE 27.42', page: 5 }]),
      sharesPreIssue: cell('many', 'many shares'),
      reservation: items([{ category: 'QIB', shares: 54000, quote: 'QIB 54,000', page: 6 }]),
      nonsense: cell(1, '1'),
    });
    expect(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.issues.map((i) => i.code)]))).toEqual({
      kpis: [], sharesPreIssue: ['CONTRACT_SHAPE'], reservation: [], nonsense: ['UNKNOWN_FIELD'],
    });
    expect(getShadowCounters()['filing-persister.newFields|RHP']).toMatchObject({ writes: 1, wouldRefuse: 0, contractByCode: { CONTRACT_SHAPE: 1, UNKNOWN_FIELD: 1 } });
    resetShadowCounters();
  });
  it('applies the field rules with the values the caller holds', () => {
    const out = run({ refund_date: cell('2026-12-21', 'Refunds 21 December 2026') }, { allotmentDate: '2026-12-22' });
    expect(out.refund_date.ok).toBe(false);
    resetShadowCounters();
  });
  it('the column gate accepts a list quoted item by item', () => {
    const verdict = evaluateWrite({ door: 'x', source: 'RHP', fields: { competitiveStrengths: [{ text: 'Integrated manufacturing', quote: 'Integrated manufacturing', page: 2 }] } });
    expect(verdict.wouldRefuse).toBe(false);
  });
});

describe('rules corrected against live values (23 Dec 2026)', () => {
  const objects = [{ sno: 1, description: 'Working capital', amount: 9.75 }, { sno: 2, description: 'General purposes', amount: 2.11 }];

  it('SME: a stored fresh issue net of the market maker portion does not refuse right objects', () => {
    const ctx = newFieldContext({ issue_size: '170400000.00', fresh_issue: '110800000.00', ofs_issue: '30000000.00' });
    expect(checkObjectives(objects, ctx)).toEqual([]);
  });

  it('objects above the whole fresh part of the issue are still refused', () => {
    const ctx = newFieldContext({ issue_size: '140000000.00', fresh_issue: '110000000.00', ofs_issue: '30000000.00' });
    expect(checkObjectives(objects, ctx)[0].code).toBe('OBJECTS_ABOVE_FRESH');
  });

  it('anchor percentages may round above 100 by half a paisa per row', () => {
    expect(checkAnchor(Array.from({ length: 50 }, () => ({ percentOfIssue: 2.001 })), {})).toEqual([]);
    expect(checkAnchor([{ percentOfIssue: 60 }, { percentOfIssue: 41 }], {})[0].code).toBe('ANCHOR_PCT_ABOVE_100');
  });

  it('a falling subscription figure is flagged, not refused: exchanges revise down and the newest wins (OD-268)', () => {
    const issues = checkSubscription([{ category: 'QIB', times: 13.05 }], { previousTimes: { QIB: 18.12 } });
    expect(issues.map((i) => [i.code, i.severity])).toEqual([['FIGURE_WENT_DOWN', 'FLAG']]);
  });
});

describe('W1: objects of the issue do not refuse right values (review 20261223-R-2114-1)', () => {
  const row = (sno: number, description: string, amount: number) => ({ sno, description, amount });
  // Read from ipodhan.com on 23 Dec 2026: the table lists the offer for sale as one of its objects.
  const bioMedica = [row(1, 'Repayment of loan', 6.5), row(2, 'New manufacturing facility', 28.5), row(3, 'General Corporate Purposes', 7.05), row(4, 'Offer for Sale (OFS)', 5.24), row(5, 'Issue Expense', 5.14)];
  const bioMedicaCtx = newFieldContext({ segment: 'SME', issue_size: '524300000.00', fresh_issue: '445600000.00', ofs_issue: '52400000.00' });

  it('an offer for sale line is the sellers money, not part of the fresh issue', () => {
    expect(checkObjectives(bioMedica, bioMedicaCtx)).toEqual([]);
    const marc = [row(1, 'Capital expenditure', 10.25), row(2, 'Working Capital', 17.5), row(3, 'General Corporate Purposes', 2.37), row(4, 'Offer for Sale (OFS)', 8.46)];
    expect(checkObjectives(marc, newFieldContext({ segment: 'SME', issue_size: '425900000.00', fresh_issue: '319100000.00', ofs_issue: '84600000.00' }))).toEqual([]);
  });

  it('an offer for sale line bigger than the offer for sale is still counted', () => {
    expect(checkObjectives([...bioMedica, row(6, 'Offer for Sale', 40)], bioMedicaCtx)[0]?.code).toBe('OBJECTS_ABOVE_FRESH');
  });

  it('the other objects above the fresh issue are still refused beside an offer for sale line', () => {
    expect(checkObjectives([...bioMedica, row(6, 'Working capital', 3)], bioMedicaCtx)[0]?.code).toBe('OBJECTS_ABOVE_FRESH');
  });

  it('SME, no OFS stored: a fresh figure short by a market maker portion is net of it', () => {
    const ctx = newFieldContext({ segment: 'SME', issue_size: '500000000', fresh_issue: '475000000' });
    // Accepted, and counted: an offer for sale neither stored nor listed would read the same.
    expect(checkObjectives([row(1, 'Working capital', 50)], ctx).map((i) => [i.code, i.severity])).toEqual([['OBJECTS_FRESH_TAKEN_AS_NET_OF_MARKET_MAKER', 'FLAG']]);
    expect(checkObjectives([row(1, 'Working capital', 47.5)], ctx)).toEqual([]);
    expect(checkObjectives([row(1, 'Working capital', 51)], ctx)[0]?.code).toBe('OBJECTS_ABOVE_FRESH');
  });

  it('no market maker relief on a mainboard issue, or when the gap is too big to be one', () => {
    const main = newFieldContext({ segment: 'MAINBOARD', issue_size: '500000000', fresh_issue: '475000000' });
    expect(checkObjectives([row(1, 'Working capital', 50)], main)[0]?.code).toBe('OBJECTS_ABOVE_FRESH');
    const big = newFieldContext({ segment: 'SME', issue_size: '500000000', fresh_issue: '400000000' });
    expect(checkObjectives([row(1, 'Working capital', 50)], big)[0]?.code).toBe('OBJECTS_ABOVE_FRESH');
  });
});

describe('W4: an exchange or registrar that is the issuer keeps its own website', () => {
  const site = (url: string, company?: string) => codes('company_website', url, newFieldContext({ company_name: company }));

  it('accepts the issuer own site', () => {
    expect(site('https://www.nseindia.com', 'National Stock Exchange of India Ltd.')).toEqual([]);
    expect(site('https://www.kfintech.com', 'KFin Technologies Limited')).toEqual([]);
    expect(site('https://www.bseindia.com', 'BSE Limited')).toEqual([]);
    expect(site('https://www.bigshareonline.com', 'Bigshare Services Pvt. Ltd.')).toEqual([]);
  });

  it('still refuses those sites for any other company, and aggregators and the regulator always', () => {
    expect(site('https://www.nseindia.com', 'Acme Ltd')).toEqual(['NOT_THE_COMPANY_SITE']);
    expect(site('https://www.nseindia.com', 'KFin Technologies Limited')).toEqual(['NOT_THE_COMPANY_SITE']);
    expect(site('https://www.kfintech.com')).toEqual(['NOT_THE_COMPANY_SITE']);
    expect(site('https://www.chittorgarh.com', 'BSE Limited')).toEqual(['NOT_THE_COMPANY_SITE']);
    expect(site('https://www.sebi.gov.in', 'National Stock Exchange of India Ltd')).toEqual(['NOT_THE_COMPANY_SITE']);
  });
});
