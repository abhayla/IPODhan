import { sql } from 'drizzle-orm';
import type { AdminClaimDb } from '../admin-claim';
import { SOURCE_TYPES, type SourceType } from '../source-row';
import { validateRankRules } from './rank-rule-lookup';
import { FIELD_GROUPS, RULE_SET_KEYS, type FieldGroup, type RankRulesLoader, type RankRulesSnapshot, type RankRuleSet, type RuleSetKey } from './rank-rule-types';

// D3, D6, D31: the rank rules live in table write_path_rank_rules, one row per rule set and field
// group, seeded identically on prod and staging by the migration. This file turns those rows into
// the snapshot the lookup uses. It never repairs a row: a bad row is reported with its reason.
export interface RankRuleRow {
  ruleSet: string;
  fieldGroup: string;
  tiers: unknown;
  updatedAt?: Date | string | null;
}

export interface RankRulesFromRows {
  snapshot: RankRulesSnapshot | null;
  problems: string[];
}

const isSourceType = (v: unknown): v is SourceType => typeof v === 'string' && (SOURCE_TYPES as readonly string[]).includes(v);

export function rankRulesFromRows(rows: readonly RankRuleRow[]): RankRulesFromRows {
  const problems: string[] = [];
  const found = new Map<string, readonly (readonly SourceType[])[]>();
  let latest = '';
  for (const row of rows) {
    const where = `${row.ruleSet}.${row.fieldGroup}`;
    if (!(RULE_SET_KEYS as readonly string[]).includes(row.ruleSet) || !(FIELD_GROUPS as readonly string[]).includes(row.fieldGroup)) {
      problems.push(`${where}: unknown rule set or field group`);
      continue;
    }
    if (found.has(where)) {
      problems.push(`${where}: two rows`);
      continue;
    }
    const tiers = row.tiers;
    const shapeOk = Array.isArray(tiers) && tiers.length > 0 && tiers.every((t) => Array.isArray(t) && t.length > 0 && t.every(isSourceType));
    if (!shapeOk) {
      problems.push(`${where}: tiers must be a non-empty list of non-empty lists of source types`);
      continue;
    }
    found.set(where, tiers as (readonly SourceType[])[]);
    const stamp = row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt ? String(row.updatedAt) : '';
    if (stamp > latest) latest = stamp;
  }
  for (const key of RULE_SET_KEYS) {
    for (const group of FIELD_GROUPS) {
      if (!found.has(`${key}.${group}`)) problems.push(`${key}.${group}: row missing`);
    }
  }
  if (problems.length) return { snapshot: null, problems };
  const ruleSets = {} as Record<RuleSetKey, RankRuleSet>;
  for (const key of RULE_SET_KEYS) {
    const groups = {} as Record<FieldGroup, readonly (readonly SourceType[])[]>;
    for (const group of FIELD_GROUPS) groups[group] = found.get(`${key}.${group}`)!;
    ruleSets[key] = { key, groups };
  }
  const snapshot: RankRulesSnapshot = { version: `db-${latest}`, ruleSets };
  const structural = validateRankRules(snapshot);
  return structural.length ? { snapshot: null, problems: structural } : { snapshot, problems: [] };
}

// Throws with every reason when the table is incomplete or invalid. The resolver (W6) decides
// whether to fall back to SEED_RANK_RULES; this never does so silently (signal-ownership R6).
export function createDbRankRulesLoader(db: AdminClaimDb): RankRulesLoader {
  return {
    load: async () => {
      const result = (await db.execute(sql`SELECT rule_set AS "ruleSet", field_group AS "fieldGroup", tiers, updated_at AS "updatedAt" FROM write_path_rank_rules`)) as { rows?: RankRuleRow[] } | RankRuleRow[];
      const rows = Array.isArray(result) ? result : (result.rows ?? []);
      const { snapshot, problems } = rankRulesFromRows(rows);
      if (!snapshot) throw new Error(`write_path_rank_rules is not usable: ${problems.join('; ')}`);
      return snapshot;
    },
  };
}

// W5 proof: the prod and staging tables must hold the same rules. Compares order only, not version.
export function diffRankRules(a: RankRulesSnapshot, b: RankRulesSnapshot): string[] {
  const diffs: string[] = [];
  for (const key of RULE_SET_KEYS) {
    for (const group of FIELD_GROUPS) {
      const left = JSON.stringify(a.ruleSets[key]?.groups[group] ?? null);
      const right = JSON.stringify(b.ruleSets[key]?.groups[group] ?? null);
      if (left !== right) diffs.push(`${key}.${group}: ${left} vs ${right}`);
    }
  }
  return diffs;
}
