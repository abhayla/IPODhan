import type { SourceType } from '../source-row';

// D9: four rule sets, plus SME_ANY_VENUE (coordinator ruling 17 Dec: SME with the venue not yet known). D26-D29: each one lists, per field group, tiers of source types, best first.
export const RULE_SET_KEYS = ['NSE_MAINBOARD', 'BSE_MAINBOARD', 'NSE_SME', 'BSE_SME', 'SME_ANY_VENUE'] as const;
export type RuleSetKey = (typeof RULE_SET_KEYS)[number];

// D16: linked fields are decided as a group. "anchor" is the anchor_* fields (the anchor report ranks there). "other" is every other field (D29).
export const FIELD_GROUPS = ['date', 'price', 'size', 'anchor', 'other'] as const;
export type FieldGroup = (typeof FIELD_GROUPS)[number];

// Sources inside one tier have equal rank; the later filing or published date wins (D19).
export type RankTier = readonly SourceType[];

export type GroupRanking = readonly RankTier[];

export interface RankRuleSet {
  key: RuleSetKey;
  groups: Record<FieldGroup, GroupRanking>;
}

// What a settings table row set loads into (D6, D31). One table, same on prod and staging (D3).
export interface RankRulesSnapshot {
  version: string;
  ruleSets: Record<RuleSetKey, RankRuleSet>;
}

// D6/D31: the seed below is the fallback; the settings-table loader implements this later.
export interface RankRulesLoader {
  load(): Promise<RankRulesSnapshot>;
}
