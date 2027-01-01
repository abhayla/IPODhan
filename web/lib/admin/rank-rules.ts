/**
 * Admin rank-rule table (designlog D3, D6, D31; M-WRITE W10c): read the table, preview an edit, save it.
 * One row per rule set and field group, the same table on prod and staging. A save is refused unless the
 * WHOLE edited table passes the loader the resolver uses, and it commits together with its
 * write_path_rule_changes record (old order, new order, reason, who). Nothing here rewrites past IPOs.
 */
import { and, asc, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { ipoDetails, ipos, writePathRankRules, writePathRuleChanges } from '@ipodhan/shared/db/schema';
import { REREAD_WINDOW_DAYS_AFTER_CLOSE, inRereadWindow } from '@ipodhan/shared/utils/reread-window';
import {
  FIELD_GROUPS,
  OVERRIDE_REASON_MIN_CHARS,
  RANKABLE_SOURCE_TYPES,
  RULE_SET_KEYS,
  checkRankRuleEdit,
  checkRuleChange,
  orderRuleSet,
  type OverrideIssue,
  type RankRuleEdit,
} from '@ipodhan/shared/write-path';
import { recordRuleChange } from '@/lib/admin/field-overrides';

export interface RankRuleView {
  ruleSet: string;
  fieldGroup: string;
  tiers: unknown;
  updatedBy: string;
  updatedAt: string;
}

// Coordinator ruling 18 Dec 2026 04:57 IST (clarifies D3/D31): production is the one writable home of the
// rank table; staging shows it read-only and receives prod's table by a sync (row E-W5b-nightly-diff).
// The deploy starts the web app with DEPLOY_SLOT=prod|staging, so anything else (dev, test) is read-only too.
export const rankRulesEditable = (env: Record<string, string | undefined> = process.env): boolean => env.DEPLOY_SLOT === 'prod';

export const rankRuleLimits = () => ({
  ruleSets: RULE_SET_KEYS,
  fieldGroups: FIELD_GROUPS,
  sources: RANKABLE_SOURCE_TYPES,
  reasonMin: OVERRIDE_REASON_MIN_CHARS,
});

// updated_at is a naive timestamp stored in UTC (ist-timezone rule); the screen converts it to IST.
export async function listRankRules(): Promise<RankRuleView[]> {
  const rows = await getDb().select().from(writePathRankRules).orderBy(asc(writePathRankRules.ruleSet), asc(writePathRankRules.fieldGroup));
  const order = (list: readonly string[], v: string) => list.indexOf(v);
  return rows
    .map((r) => ({ ruleSet: r.ruleSet, fieldGroup: r.fieldGroup, tiers: r.tiers, updatedBy: r.updatedBy, updatedAt: r.updatedAt.toISOString() }))
    .sort((a, b) => order(RULE_SET_KEYS, a.ruleSet) - order(RULE_SET_KEYS, b.ruleSet) || order(FIELD_GROUPS, a.fieldGroup) - order(FIELD_GROUPS, b.fieldGroup));
}

const issue = (message: string): OverrideIssue => ({ code: 'OVERRIDE_ORDER_INVALID', message });

export const AFFECTED_NAMES_SHOWN = 20;
export const RULE_CHANGES_SHOWN = 100;

export interface AffectedIpos {
  total: number;
  names: string[];
}

/** The IPOs a change of this rule set reaches: open, upcoming or closed within 7 days (D177), same rule set as the live decider. */
async function affectedIpos(ruleSet: string): Promise<AffectedIpos> {
  const now = new Date();
  // One spare day: the exact India-date window is applied by inRereadWindow below.
  const since = new Date(now.getTime() - (REREAD_WINDOW_DAYS_AFTER_CLOSE + 1) * 86_400_000).toISOString().slice(0, 10);
  const rows = await getDb()
    .select({
      name: ipos.companyName,
      status: ipos.status,
      closeDate: ipos.closeDate,
      segment: ipos.segment,
      listingExchanges: ipos.listingExchanges,
      offeringType: ipos.offeringType,
      designatedExchange: ipoDetails.designatedExchange,
    })
    .from(ipos)
    .leftJoin(ipoDetails, eq(ipoDetails.ipoId, ipos.id))
    .where(or(inArray(ipos.status, ['UPCOMING', 'OPEN']), gte(ipos.closeDate, since)))
    .orderBy(asc(ipos.companyName));
  const names = rows.filter((r) => inRereadWindow(r, now) && orderRuleSet({ ...r, bookBuilt: false })?.key === ruleSet).map((r) => r.name);
  return { total: names.length, names: names.slice(0, AFFECTED_NAMES_SHOWN) };
}

export interface RuleChangeView {
  id: string;
  ruleSet: string;
  fieldGroup: string | null;
  fieldKey: string | null;
  companyName: string | null;
  oldOrder: unknown;
  newOrder: unknown;
  changedBy: string;
  reason: string;
  changedAt: string;
}

/** Whole-table and one-IPO changes together, newest first. A one-IPO row whose IPO is gone still lists. */
export async function listRankRuleChanges(): Promise<RuleChangeView[]> {
  const rows = await getDb()
    .select({
      id: writePathRuleChanges.id,
      ruleSet: writePathRuleChanges.ruleSet,
      fieldGroup: writePathRuleChanges.fieldGroup,
      fieldKey: writePathRuleChanges.fieldKey,
      companyName: sql<string | null>`CASE WHEN ${writePathRuleChanges.ipoId} IS NULL THEN NULL ELSE coalesce(${ipos.companyName}, 'an IPO since removed') END`,
      oldOrder: writePathRuleChanges.oldOrder,
      newOrder: writePathRuleChanges.newOrder,
      changedBy: writePathRuleChanges.changedBy,
      reason: writePathRuleChanges.reason,
      changedAt: writePathRuleChanges.changedAt,
    })
    .from(writePathRuleChanges)
    .leftJoin(ipos, eq(ipos.id, writePathRuleChanges.ipoId))
    .orderBy(desc(writePathRuleChanges.changedAt))
    .limit(RULE_CHANGES_SHOWN);
  return rows.map((r) => ({ ...r, changedAt: r.changedAt.toISOString() }));
}

/** Same checks as save, no write: what the admin sees before pressing save. */
export async function previewRankRuleEdit(
  edit: RankRuleEdit,
  reason: string
): Promise<{ issues: OverrideIssue[]; oldTiers?: unknown; newTiers?: unknown; affected?: AffectedIpos }> {
  const rows = await getDb().select().from(writePathRankRules);
  const out = judge(rows, edit, reason);
  return out.issues.length ? out : { ...out, affected: await affectedIpos(edit.ruleSet) };
}

function judge(rows: Array<{ ruleSet: string; fieldGroup: string; tiers: unknown }>, edit: RankRuleEdit, reason: string, changedBy = 'preview') {
  const check = checkRankRuleEdit(rows, edit);
  if (!check.ok) return { issues: check.problems.map(issue) };
  const issues = checkRuleChange({ ruleSet: edit.ruleSet, reason, changedBy, oldOrder: check.oldTiers, newOrder: check.newTiers });
  return issues.length ? { issues } : { issues: [], oldTiers: check.oldTiers, newTiers: check.newTiers };
}

export async function saveRankRuleEdit(edit: RankRuleEdit, reason: string, admin: { adminId: string; adminName: string }): Promise<{ issues: OverrideIssue[]; saved: boolean }> {
  // Names are not unique, so the record carries the id as well.
  const who = `${admin.adminName} (${admin.adminId})`.slice(0, 100);
  return getDb().transaction(async (tx) => {
    // Lock the whole table: validation reads every row, so two concurrent edits cannot jointly break it.
    const rows = (await tx.execute(sql`SELECT rule_set AS "ruleSet", field_group AS "fieldGroup", tiers FROM write_path_rank_rules FOR UPDATE`)).rows as Array<{
      ruleSet: string;
      fieldGroup: string;
      tiers: unknown;
    }>;
    const out = judge(rows, edit, reason, who);
    if (out.issues.length) return { issues: out.issues, saved: false };
    await tx
      .update(writePathRankRules)
      .set({ tiers: edit.tiers, updatedBy: who, updatedAt: sql`now()` })
      .where(and(eq(writePathRankRules.ruleSet, edit.ruleSet), eq(writePathRankRules.fieldGroup, edit.fieldGroup)));
    const logged = await recordRuleChange({ ruleSet: edit.ruleSet, fieldGroup: edit.fieldGroup, reason, changedBy: who, oldOrder: out.oldTiers, newOrder: out.newTiers }, tx);
    if (logged.issues.length) throw new Error(`rule change record refused: ${logged.issues.map((i) => i.message).join('; ')}`);
    return { issues: [], saved: true };
  });
}

