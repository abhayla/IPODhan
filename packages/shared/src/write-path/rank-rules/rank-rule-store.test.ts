import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIELD_GROUPS, RULE_SET_KEYS, SEED_RANK_RULES, createDbRankRulesLoader, diffRankRules, rankRulesFromRows, validateRankRules, type RankRuleRow } from './index';

const seedRows = (): RankRuleRow[] =>
  RULE_SET_KEYS.flatMap((ruleSet) => FIELD_GROUPS.map((fieldGroup) => ({ ruleSet, fieldGroup, tiers: SEED_RANK_RULES.ruleSets[ruleSet].groups[fieldGroup], updatedAt: '2026-12-18T00:00:00Z' })));

describe('rankRulesFromRows', () => {
  it('rebuilds the seed exactly from 25 rows', () => {
    const { snapshot, problems } = rankRulesFromRows(seedRows());
    expect(problems).toEqual([]);
    expect(diffRankRules(snapshot!, SEED_RANK_RULES)).toEqual([]);
    expect(snapshot!.version).toBe('db-2026-12-18T00:00:00.000Z');
  });
  it('names a missing row', () => {
    const rows = seedRows().filter((r) => !(r.ruleSet === 'NSE_SME' && r.fieldGroup === 'price'));
    expect(rankRulesFromRows(rows)).toEqual({ snapshot: null, problems: ['NSE_SME.price: row missing'] });
  });
  it('names a duplicate, an unknown group and a bad tier list', () => {
    const rows = [...seedRows(), { ruleSet: 'NSE_SME', fieldGroup: 'price', tiers: [] }, { ruleSet: 'NSE_SME', fieldGroup: 'colour', tiers: [] }];
    expect(rankRulesFromRows(rows).problems).toEqual(['NSE_SME.price: two rows', 'NSE_SME.colour: unknown rule set or field group']);
    const bad = seedRows().map((r) => (r.ruleSet === 'BSE_SME' && r.fieldGroup === 'date' ? { ...r, tiers: [['BSE', 'GMP']] } : r));
    expect(rankRulesFromRows(bad).problems).toEqual(['BSE_SME.date: tiers must be a non-empty list of non-empty lists of source types', 'BSE_SME.date: row missing']);
  });
  it('refuses an edit that breaks a structural rule (BSE under NSE SME, D22)', () => {
    const rows = seedRows().map((r) => (r.ruleSet === 'NSE_SME' && r.fieldGroup === 'date' ? { ...r, tiers: [['NSE'], ['BSE'], ['LEGACY']] } : r));
    const { snapshot, problems } = rankRulesFromRows(rows);
    expect(snapshot).toBeNull();
    expect(problems).toEqual(['NSE_SME.date: BSE is not a source (D22)']);
  });
});

describe('createDbRankRulesLoader', () => {
  it('loads from execute() rows, in either driver shape', async () => {
    for (const shape of [(r: RankRuleRow[]) => ({ rows: r }), (r: RankRuleRow[]) => r]) {
      const snapshot = await createDbRankRulesLoader({ execute: async () => shape(seedRows()) }).load();
      expect(validateRankRules(snapshot)).toEqual([]);
    }
  });
  it('throws with the reason when the table is empty', async () => {
    await expect(createDbRankRulesLoader({ execute: async () => ({ rows: [] }) }).load()).rejects.toThrow(/write_path_rank_rules is not usable: .*row missing/);
  });
});

describe('diffRankRules', () => {
  it('prints each differing rule set and group', () => {
    const changed = structuredClone(SEED_RANK_RULES);
    changed.ruleSets.BSE_MAINBOARD.groups.size = [['BSE'], ['LEGACY']];
    const diffs = diffRankRules(SEED_RANK_RULES, changed);
    expect(diffs).toHaveLength(1);
    expect(diffs[0]).toMatch(/^BSE_MAINBOARD\.size: /);
  });
});

describe('migration seed (D3: same table on prod and staging)', () => {
  it('inserts exactly the in-code seed', () => {
    const sqlText = readFileSync(resolve(__dirname, '../../../../../web/drizzle/migrations/20261218040000_write_path_rank_rules.sql'), 'utf8');
    const rows = [...sqlText.matchAll(/\('([A-Z_]+)', '([a-z]+)', '(\[.*?\])'::jsonb\)/g)].map((m) => ({ ruleSet: m[1], fieldGroup: m[2], tiers: JSON.parse(m[3]) }));
    expect(rows).toHaveLength(25);
    const { snapshot, problems } = rankRulesFromRows(rows);
    expect(problems).toEqual([]);
    expect(diffRankRules(snapshot!, SEED_RANK_RULES)).toEqual([]);
  });
});
