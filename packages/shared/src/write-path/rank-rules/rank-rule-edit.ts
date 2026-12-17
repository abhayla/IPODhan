import { SOURCE_TYPES, type SourceType } from '../source-row';
import { FIELD_GROUPS, RULE_SET_KEYS } from './rank-rule-types';
import { rankRulesFromRows, type RankRuleRow } from './rank-rule-store';

// W10c (D6, D31): one admin edit of one rank rule (a rule set + field group). The check runs the
// WHOLE edited table through the same loader the resolver uses, so a table the loader would refuse
// can never be saved. Pure: the caller reads the rows (locked) and writes them.
export interface RankRuleEdit {
  ruleSet: string;
  fieldGroup: string;
  tiers: unknown;
  // The order the admin saw when they started. A save made on a stale screen is refused.
  expectedOldTiers: unknown;
}

export type RankRuleEditCheck =
  | { ok: true; oldTiers: SourceType[][]; newTiers: SourceType[][] }
  | { ok: false; problems: string[] };

// Source types an admin may place in a tier: ADMIN and PROSPECTUS are never tiers (D13, D30).
export const RANKABLE_SOURCE_TYPES: readonly SourceType[] = SOURCE_TYPES.filter((s) => s !== 'ADMIN' && s !== 'PROSPECTUS');

export function checkRankRuleEdit(rows: readonly RankRuleRow[], edit: RankRuleEdit): RankRuleEditCheck {
  if (!(RULE_SET_KEYS as readonly string[]).includes(edit.ruleSet) || !(FIELD_GROUPS as readonly string[]).includes(edit.fieldGroup)) {
    return { ok: false, problems: [`${edit.ruleSet}.${edit.fieldGroup}: unknown rule set or field group`] };
  }
  const target = rows.find((r) => r.ruleSet === edit.ruleSet && r.fieldGroup === edit.fieldGroup);
  if (!target) return { ok: false, problems: [`${edit.ruleSet}.${edit.fieldGroup}: row missing`] };
  if (JSON.stringify(target.tiers) !== JSON.stringify(edit.expectedOldTiers)) {
    return { ok: false, problems: [`${edit.ruleSet}.${edit.fieldGroup}: changed by someone else since you opened it; reload and try again`] };
  }
  const edited = rows.map((r) => (r === target ? { ...r, tiers: edit.tiers } : r));
  const loaded = rankRulesFromRows(edited);
  if (!loaded.snapshot) return { ok: false, problems: loaded.problems };
  return { ok: true, oldTiers: target.tiers as SourceType[][], newTiers: edit.tiers as SourceType[][] };
}
