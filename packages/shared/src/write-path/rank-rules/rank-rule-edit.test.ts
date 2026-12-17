import { describe, expect, it } from 'vitest';
import { FIELD_GROUPS, RULE_SET_KEYS, SEED_RANK_RULES, checkRankRuleEdit, type RankRuleRow } from './index';

const seedRows = (): RankRuleRow[] =>
  RULE_SET_KEYS.flatMap((ruleSet) => FIELD_GROUPS.map((fieldGroup) => ({ ruleSet, fieldGroup, tiers: SEED_RANK_RULES.ruleSets[ruleSet].groups[fieldGroup] })));
const old = SEED_RANK_RULES.ruleSets.BSE_MAINBOARD.groups.price;

describe('checkRankRuleEdit', () => {
  it('accepts a valid reorder and returns old and new order', () => {
    const tiers = [['NSE'], ['BSE'], ...old.slice(2)];
    const r = checkRankRuleEdit(seedRows(), { ruleSet: 'BSE_MAINBOARD', fieldGroup: 'price', tiers, expectedOldTiers: old });
    expect(r).toEqual({ ok: true, oldTiers: old, newTiers: tiers });
  });
  it('refuses a stale screen', () => {
    const r = checkRankRuleEdit(seedRows(), { ruleSet: 'BSE_MAINBOARD', fieldGroup: 'price', tiers: [['BSE']], expectedOldTiers: [['NSE']] });
    expect(r).toEqual({ ok: false, problems: ['BSE_MAINBOARD.price: changed by someone else since you opened it; reload and try again'] });
  });
  it('refuses what the loader refuses: BSE under NSE SME (D22), a repeated source, ADMIN as a tier, an empty tier', () => {
    const cases: [string, unknown, RegExp][] = [
      ['NSE_SME', [['NSE'], ['BSE'], ['LEGACY']], /BSE is not a source \(D22\)/],
      ['BSE_MAINBOARD', [['BSE'], ['BSE', 'NSE']], /a source appears twice/],
      ['BSE_MAINBOARD', [['ADMIN'], ['BSE']], /ADMIN and PROSPECTUS are not tiers/],
      ['BSE_MAINBOARD', [['BSE'], []], /non-empty list/],
      ['BSE_MAINBOARD', 'BSE', /non-empty list/],
    ];
    for (const [ruleSet, tiers, re] of cases) {
      const rows = seedRows();
      const expectedOldTiers = rows.find((x) => x.ruleSet === ruleSet && x.fieldGroup === 'price')!.tiers;
      const r = checkRankRuleEdit(rows, { ruleSet, fieldGroup: 'price', tiers, expectedOldTiers });
      expect(r.ok).toBe(false);
      expect((r as { problems: string[] }).problems.join(' ')).toMatch(re);
    }
  });
  it('refuses an unknown rule set or group', () => {
    expect(checkRankRuleEdit(seedRows(), { ruleSet: 'X', fieldGroup: 'price', tiers: [['NSE']], expectedOldTiers: [] }).ok).toBe(false);
  });
});
