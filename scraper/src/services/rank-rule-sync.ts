import { diffRankRules, rankRulesFromRows, type RankRuleRow } from '@ipodhan/shared/write-path';

// D3/D31 + coordinator ruling D31-clarification-20261218-prod-home: prod is the one writable home of
// write_path_rank_rules; staging holds a copy. This is the one decision both the nightly report and
// the repair use: read two row sets, say what differs, and name the rows staging must hold. It never
// proposes a write to prod, and it never copies a prod table that is not usable on its own.
export type SyncVerdict = 'SAME' | 'DIFFERENT' | 'PROD_UNUSABLE';

export interface RankRuleSyncPlan {
  verdict: SyncVerdict;
  // diffRankRules lines (order only) when both tables are usable, else a per-row list.
  differences: string[];
  // Reasons prod cannot be copied (verdict PROD_UNUSABLE) and, as information, why staging is not usable.
  prodProblems: string[];
  stagingProblems: string[];
  upserts: RankRuleRow[];
  deletes: { ruleSet: string; fieldGroup: string }[];
}

const keyOf = (r: { ruleSet: string; fieldGroup: string }) => `${r.ruleSet}.${r.fieldGroup}`;

export function planRankRuleSync(prodRows: readonly RankRuleRow[], stagingRows: readonly RankRuleRow[]): RankRuleSyncPlan {
  const prod = rankRulesFromRows(prodRows);
  const staging = rankRulesFromRows(stagingRows);
  const base = { prodProblems: prod.problems, stagingProblems: staging.problems };
  if (!prod.snapshot) return { verdict: 'PROD_UNUSABLE', differences: [], upserts: [], deletes: [], ...base };

  const stagingByKey = new Map(stagingRows.map((r) => [keyOf(r), r]));
  const prodKeys = new Set(prodRows.map(keyOf));
  const upserts = prodRows.filter((p) => {
    const s = stagingByKey.get(keyOf(p));
    return !s || JSON.stringify(s.tiers) !== JSON.stringify(p.tiers);
  });
  const deletes = stagingRows.filter((s) => !prodKeys.has(keyOf(s))).map((s) => ({ ruleSet: s.ruleSet, fieldGroup: s.fieldGroup }));

  const differences = staging.snapshot
    ? diffRankRules(prod.snapshot, staging.snapshot)
    : [...upserts.map((u) => `${keyOf(u)}: ${stagingByKey.has(keyOf(u)) ? 'differs' : 'row missing on staging'}`), ...deletes.map((d) => `${keyOf(d)}: extra row on staging`)];
  const verdict: SyncVerdict = upserts.length === 0 && deletes.length === 0 ? 'SAME' : 'DIFFERENT';
  return { verdict, differences, upserts, deletes, ...base };
}
