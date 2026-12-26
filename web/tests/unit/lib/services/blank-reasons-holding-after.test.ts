import { describe, expect, it, vi } from 'vitest';
import { holdingAfterReason, loadBlankReasons } from '@/lib/services/blank-reasons-read';
import { blankReasons, groupBlankReasons } from '@/lib/ipo-detail/blank-reason';
import { EXTRACTOR_VERSION } from '../../../../../scraper/src/services/extractor-version-floors';

const stored = vi.hoisted(() => ({ states: [] as unknown[] }));

vi.mock('@/lib/db', async () => {
  const { documentFieldStates } = await import('@ipodhan/shared/db/schema');
  const rows = (table: unknown) => {
    const result = Promise.resolve(table === documentFieldStates ? stored.states : []);
    const chain = { where: () => chain, orderBy: () => chain, then: result.then.bind(result) };
    return chain;
  };
  return { db: { select: () => ({ from: rows }) } };
});
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));
const none = vi.hoisted(() => () => Promise.resolve([]));
vi.mock('@ipodhan/shared/repositories/promoters-repository', () => ({ PromotersRepository: class { listPromotersByIpo = none; } }));
vi.mock('@ipodhan/shared/repositories/ipo-risk-factors-repository', () => ({ IpoRiskFactorsRepository: class { listByIpo = none; } }));
vi.mock('@ipodhan/shared/repositories/ipo-intermediaries-repository', () => ({ IpoIntermediariesRepository: class { listByIpo = none; } }));
vi.mock('@/lib/repositories/selling-shareholder-repository', () => ({ SellingShareholderRepository: class { listByIpo = none; } }));

const POST = 'promoter_group_holding_post_pct';
const rhp = { id: 'rhp', type: 'RHP', extractionStatus: 'COMPLETED', isActive: true };
const prospectus = { ...rhp, id: 'pro', type: 'PROSPECTUS' };
const state = (answer: { s: string; r?: string }, over: Record<string, unknown> = {}) => ({
  documentId: 'rhp', readerVersion: EXTRACTOR_VERSION, answers: { [POST]: answer }, ...over,
});
const awaitsPrice = { s: 'STATED_NOT_PRINTED', r: 'post_issue_holding_awaits_price' };
const reason = (over: Partial<Parameters<typeof holdingAfterReason>[0]> = {}) =>
  holdingAfterReason({ status: 'OPEN', hasPre: true, documents: [rhp], states: [state(awaitsPrice)], failures: [], ...over });

describe('holdingAfterReason', () => {
  it('says the price is not fixed yet while the issue is open or upcoming', () => {
    expect(reason()).toBe('AWAITS_FINAL_PRICE');
    expect(reason({ status: 'UPCOMING' })).toBe('AWAITS_FINAL_PRICE');
  });

  it('awaits the final prospectus once bidding closes, and after listing says we do not have it', () => {
    expect(reason({ status: 'CLOSED' })).toBe('AWAITS_FINAL_PROSPECTUS');
    expect(reason({ status: 'LISTED' })).toBe('NO_FINAL_PROSPECTUS');
    expect(reason({ status: 'POSTPONED' })).toBeUndefined();
  });

  it('gives no reason where any document, a draft included, gave the figure', () => {
    const drhp = { ...rhp, id: 'd', type: 'DRHP' };
    expect(reason({ documents: [drhp], states: [state({ s: 'VALUE' }, { documentId: 'd' })] })).toBeUndefined();
  });

  it('needs every RHP on file to agree', () => {
    const two = [rhp, { ...rhp, id: 'rhp2' }];
    expect(reason({ documents: two })).toBeUndefined();
    expect(reason({ documents: two, states: [state(awaitsPrice), state({ s: 'MISSED' }, { documentId: 'rhp2' })] })).toBeUndefined();
    expect(reason({ documents: two, states: [state(awaitsPrice), state(awaitsPrice, { documentId: 'rhp2' })] })).toBe('AWAITS_FINAL_PRICE');
  });

  it('gives no price reason once a prospectus is held, read or not', () => {
    expect(reason({ status: 'LISTED', documents: [rhp, prospectus] })).toBeUndefined();
    expect(reason({ status: 'LISTED', documents: [rhp, prospectus], states: [state(awaitsPrice, { documentId: 'pro' })] })).toBeUndefined();
  });

  it('gives no reason where a figure was found but not saved, or the read is old or missing', () => {
    expect(reason({ states: [state({ s: 'VALUE' })] })).toBeUndefined();
    expect(reason({ states: [state(awaitsPrice, { readerVersion: 'extract_filing.py@2026-09-01' })] })).toBeUndefined();
    expect(reason({ states: [] })).toBeUndefined();
    expect(reason({ states: [state({ s: 'MISSED' })] })).toBeUndefined();
    expect(reason({ states: [state({ s: 'STATED_NOT_PRINTED', r: 'post_issue_holding_disagrees_with_share_counts' })] })).toBeUndefined();
  });

  it('a price not fixed does not explain a blank figure before the issue', () => {
    expect(reason({ hasPre: false })).toBeUndefined();
  });

  it('gives no reason where a check refused the figure', () => {
    const failures = [{ tableName: 'financial_data', fieldName: 'promoterHoldingPostIssue', ruleId: 'DOC_CHECK:holding', documentId: 'rhp', cause: 'refused' }];
    expect(reason({ failures })).toBeUndefined();
  });

  it('says a company with no identifiable promoter has nothing to show', () => {
    const none = { s: 'STATED_NOT_PRINTED', r: 'promoters_issuer_states_no_identifiable_promoter' };
    expect(reason({ states: [state(none)], hasPre: false })).toBe('NOT_APPLICABLE');
  });

  it('says when no offer document is held, and nothing where only a draft is', () => {
    expect(reason({ documents: [{ ...rhp, type: 'DRHP' }], states: [] })).toBeUndefined();
    expect(reason({ documents: [], states: [], hasPre: false })).toBe('NO_OFFER_DOCUMENT');
    expect(reason({ documents: [{ ...rhp, type: 'DRHP' }], states: [], hasPre: false })).toBeUndefined();
  });
});

describe('the page', () => {
  it('shows the proven reason even where another site gave a figure, under its own words', () => {
    const reasons = blankReasons({ promoterHolding: false }, {
      status: 'OPEN', openDate: null, listingDate: null, todayIst: '2026-12-26', offerTermsFiled: true,
      typeNotApplicable: new Set(), valueNotApplicable: new Set(), statedAbsent: new Set(),
      unconfirmed: new Set(['promoterHolding']), holdingAfter: 'AWAITS_FINAL_PRICE',
    });
    expect(groupBlankReasons({ ...reasons, onlyAfterIssue: true }, new Set())).toEqual([
      { reason: 'AWAITS_FINAL_PRICE', text: 'Set once the final issue price is fixed', labels: ['Promoter holding after the issue'] },
    ]);
  });

  it('reads the stored reader answers for an IPO', async () => {
    stored.states = [state(awaitsPrice)];
    const reasons = await loadBlankReasons(
      { id: 'i', status: 'LISTED', segment: 'SME', offeringType: 'IPO', listingExchanges: ['NSE'], documents: [rhp] } as never,
      { financialData: { promoterHoldingPreIssue: '100' }, statements: [] } as never
    );
    expect([reasons.promoterHolding, reasons.onlyAfterIssue]).toEqual(['NO_FINAL_PROSPECTUS', true]);
  });
});
