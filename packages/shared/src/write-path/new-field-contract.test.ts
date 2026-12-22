import { describe, expect, it } from 'vitest';
import { checkFieldCell } from './field-cell';
import { checkNewFieldValue } from './new-field-contract';
import { newField } from './new-field-registry';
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
  it('subscription: times must be bids over offered, never fall, and never come from Chittorgarh after an exchange', () => {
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

describe('rank rows (D52, D59)', () => {
  const tiers = (field: string) => rankTiers(SEED_RANK_RULES, 'BSE_MAINBOARD', field);
  it('document-only fields never rank an exchange or Chittorgarh', () => {
    for (const field of ['financials', 'shareholding', 'kpis', 'objectives']) {
      expect(tiers(field).flat()).not.toContain('CHITTORGARH');
      expect(tiers(field).flat()).not.toContain('BSE');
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
