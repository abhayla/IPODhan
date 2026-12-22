import { describe, expect, it } from 'vitest';
import { SEED_RANK_RULES, decideByOrder, orderRuleSet, FIELD_GROUPS, RULE_SET_KEYS } from '@ipodhan/shared/write-path';
import { findSourceOrderExceptions, rankOrderSwitches, ruleSetFor } from '../../../../scripts/lib/source-order-check.mjs';

const ROWS = RULE_SET_KEYS.flatMap((ruleSet) => FIELD_GROUPS.map((fieldGroup) => ({ ruleSet, fieldGroup, tiers: SEED_RANK_RULES.ruleSets[ruleSet].groups[fieldGroup] })));
const ipo = { slug: 'sagar-defence-engineering', segment: 'MAINBOARD', listingExchanges: ['BSE', 'NSE'], designatedExchange: 'BSE' };

describe('daily source-order check', () => {
  it('lists a value shown from Chittorgarh while the designated exchange states another', () => {
    const out = findSourceOrderExceptions(ROWS, [
      { ...ipo, field: 'openDate', shownSource: 'CHITTORGARH', shownValue: '2026-12-22', readings: [{ source: 'NSE', value: '2026-12-22' }, { source: 'BSE', value: '2026-12-23' }] },
    ]);
    expect(out.exceptions).toEqual([{ slug: ipo.slug, field: 'openDate', shownSource: 'CHITTORGARH', shownValue: '2026-12-22', winner: 'BSE', winnerValue: '2026-12-23' }]);
  });

  it('is quiet when the values agree, and for the exchange issue-size figure', () => {
    const out = findSourceOrderExceptions(ROWS, [
      { ...ipo, field: 'openDate', shownSource: 'CHITTORGARH', shownValue: '2026-12-22', readings: [{ source: 'BSE', value: '2026-12-22T00:00:00.000Z' }] },
      { ...ipo, field: 'issueSize', shownSource: 'CHITTORGARH', shownValue: '34092900000', readings: [{ source: 'BSE', value: '19014700000' }] },
    ]);
    expect(out.exceptions).toEqual([]);
  });

  it('names a mainboard IPO with no designated exchange', () => {
    const out = findSourceOrderExceptions(ROWS, [{ ...ipo, designatedExchange: null, field: 'lotSize', shownSource: 'NSE', shownValue: '100', readings: [] }]);
    expect(out.designatedMissing).toEqual([ipo.slug]);
  });

  it('chooses the same rule set and the same winner as the live decider', () => {
    for (const segment of ['MAINBOARD', 'SME', null] as const) {
      for (const listingExchanges of [['NSE'], ['BSE'], ['BSE', 'NSE'], []]) {
        for (const designatedExchange of ['NSE', 'BSE', null]) {
          const ctx = { segment, listingExchanges, designatedExchange, bookBuilt: false };
          expect(ruleSetFor(ctx)).toEqual(orderRuleSet(ctx));
          for (const field of ['openDate', 'priceRangeMin', 'faceValue']) {
            for (const shown of [['CHITTORGARH', null], ['DRHP', 'RHP'], ['DRHP', null], ['DRHP', 'PRICE_BAND_AD'], ['DRHP', 'PROSPECTUS'], ['NSE', null], ['BSE', null]] as const) {
              for (const [reading, hold] of [['NSE', false], ['BSE', false], ['NSE', true], ['BSE', true]] as const) {
                const live = decideByOrder({ snapshot: SEED_RANK_RULES, ctx, field, existing: { source: shown[0], docType: shown[1] }, incoming: { source: reading }, holdExchangeAgainstDocument: hold });
                const listed = findSourceOrderExceptions(ROWS, [{ slug: 's', ...ctx, field, shownSource: shown[0], shownDocType: shown[1], shownValue: '1', readings: [{ source: reading, value: '2' }] }], { hold }).exceptions.length === 1;
                expect(listed, `${segment} ${listingExchanges} ${designatedExchange} ${field} ${shown[0]} ${reading}`).toBe(live?.winner === 'INCOMING');
              }
            }
          }
        }
      }
    }
  });

  // W3: a value the hold is keeping on purpose, and the same names in another order, are not exceptions.
  it('does not fail on a held value', () => {
    const out = findSourceOrderExceptions(ROWS, [
      { ...ipo, field: 'faceValue', shownSource: 'DRHP', shownDocType: 'RHP', shownValue: '1', readings: [{ source: 'BSE', value: '10' }] },
    ]);
    expect(out.exceptions).toEqual([]);
    expect(out.held).toEqual([`${ipo.slug}.faceValue`]);
  });

  it('compares lead manager lists as sets of names', () => {
    const row = { ...ipo, field: 'leadManagers', shownSource: 'CHITTORGARH', shownValue: '["IIFL Capital Services Limited", "Nuvama Wealth Management Limited"]' };
    const list = (value: string) => findSourceOrderExceptions(ROWS, [{ ...row, readings: [{ source: 'BSE', value }] }]).exceptions;
    expect(list('["Nuvama Wealth Management Limited","IIFL Capital Services Limited"]')).toEqual([]);
    expect(list('["Motilal Oswal Investment Advisors Limited","IIFL Capital Services Limited"]')).toHaveLength(1);
  });

  // W2: the scraper decides from scraper.env, so the check reads the switch there, not from web.env.local.
  it('reads the switch from the scraper env file', () => {
    expect(rankOrderSwitches({}, 'A=1\nENABLE_RANK_TABLE_ORDER=on\n')).toEqual({ on: true, hold: true, readable: true });
    expect(rankOrderSwitches({ ENABLE_RANK_TABLE_ORDER: 'on' }, '# ENABLE_RANK_TABLE_ORDER=on\n')).toEqual({ on: false, hold: true, readable: true });
    expect(rankOrderSwitches({}, 'ENABLE_RANK_TABLE_ORDER="on"\nENABLE_RANK_ORDER_DOCUMENT_HOLD=false\n')).toEqual({ on: true, hold: false, readable: true });
    expect(rankOrderSwitches({ ENABLE_RANK_TABLE_ORDER: 'on' }, null)).toEqual({ on: true, hold: true, readable: false });
  });
});
