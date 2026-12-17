/**
 * W10c (designlog D31): the admin rank-rule table against a real database. An edit is previewed,
 * saved with its write_path_rule_changes record in one transaction, and refused (table and log
 * untouched) when the whole edited table would fail the resolver's loader.
 */
import { afterAll, describe, expect, test } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { writePathRankRules, writePathRuleChanges } from '@ipodhan/shared/db/schema';
import { createDbRankRulesLoader } from '@ipodhan/shared/write-path';
import { listRankRules, previewRankRuleEdit, saveRankRuleEdit } from '@/lib/admin/rank-rules';

const tag = `w10c-${Date.now()}`;
const admin = { adminId: 'id-1', adminName: tag };
const who = `${tag} (id-1)`;
const reason = 'integration test: swap NSE and BSE for price';
let original: unknown;
const where = and(eq(writePathRankRules.ruleSet, 'BSE_MAINBOARD'), eq(writePathRankRules.fieldGroup, 'price'));

afterAll(async () => {
  const db = getDb();
  if (original) await db.update(writePathRankRules).set({ tiers: original, updatedBy: 'seed' }).where(where);
  await db.delete(writePathRuleChanges).where(eq(writePathRuleChanges.changedBy, who));
});

describe('admin rank rules', () => {
  test('lists the 25 seeded rows', async () => {
    const rows = await listRankRules();
    expect(rows).toHaveLength(25);
    original = rows.find((r) => r.ruleSet === 'BSE_MAINBOARD' && r.fieldGroup === 'price')!.tiers;
  });

  test('refuses a bad edit and changes nothing', async () => {
    const bad = { ruleSet: 'NSE_SME', fieldGroup: 'date', tiers: [['NSE'], ['BSE'], ['LEGACY']], expectedOldTiers: (await listRankRules()).find((r) => r.ruleSet === 'NSE_SME' && r.fieldGroup === 'date')!.tiers };
    const out = await saveRankRuleEdit(bad, reason, admin);
    expect(out.saved).toBe(false);
    expect(out.issues.map((i) => i.message).join(' ')).toMatch(/D22/);
    expect(await getDb().select().from(writePathRuleChanges).where(eq(writePathRuleChanges.changedBy, who))).toHaveLength(0);
  });

  test('refuses a stale screen and a short reason', async () => {
    const tiers = (original as string[][]).slice().reverse();
    expect((await saveRankRuleEdit({ ruleSet: 'BSE_MAINBOARD', fieldGroup: 'price', tiers, expectedOldTiers: [['LEGACY']] }, reason, admin)).saved).toBe(false);
    const short = await previewRankRuleEdit({ ruleSet: 'BSE_MAINBOARD', fieldGroup: 'price', tiers: [['NSE'], ['BSE'], ...(original as string[][]).slice(2)], expectedOldTiers: original }, 'short');
    expect(short.issues[0].code).toBe('OVERRIDE_REASON_SHORT');
  });

  test('saves a valid edit with its log record; the loader reads the new order', async () => {
    const tiers = [['NSE'], ['BSE'], ...(original as string[][]).slice(2)];
    const out = await saveRankRuleEdit({ ruleSet: 'BSE_MAINBOARD', fieldGroup: 'price', tiers, expectedOldTiers: original }, reason, admin);
    expect(out).toEqual({ issues: [], saved: true });
    const [row] = await getDb().select().from(writePathRankRules).where(where);
    expect(row.tiers).toEqual(tiers);
    expect(row.updatedBy).toBe(who);
    const log = await getDb().select().from(writePathRuleChanges).where(eq(writePathRuleChanges.changedBy, who));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ ruleSet: 'BSE_MAINBOARD', fieldGroup: 'price', reason, oldOrder: original, newOrder: tiers });
    const snapshot = await createDbRankRulesLoader(getDb()).load();
    expect(snapshot.ruleSets.BSE_MAINBOARD.groups.price).toEqual(tiers);
  });
});
