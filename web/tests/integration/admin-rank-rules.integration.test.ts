/**
 * W10c (designlog D31): the admin rank-rule table against a real database. An edit is previewed,
 * saved with its write_path_rule_changes record in one transaction, and refused (table and log
 * untouched) when the whole edited table would fail the resolver's loader.
 */
import { afterAll, describe, expect, test } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { ipos, writePathRankRules, writePathRuleChanges } from '@ipodhan/shared/db/schema';
import { createDbRankRulesLoader } from '@ipodhan/shared/write-path';
import { listRankRuleChanges, listRankRules, previewRankRuleEdit, saveRankRuleEdit } from '@/lib/admin/rank-rules';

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

describe('what a table change touches, and the list of changes (W8-06, requirement 8.7)', () => {
  const ids: string[] = [];
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

  afterAll(async () => {
    await getDb().delete(ipos).where(inArray(ipos.id, ids));
  });

  test('G3: the preview names open, upcoming and closed-within-7-days IPOs of that rule set only', async () => {
    const add = async (name: string, over: object) => {
      const [row] = await getDb()
        .insert(ipos)
        .values({ companyName: `${tag} ${name}`, slug: `${tag}-${name}`, segment: 'SME', offeringType: 'IPO', listingExchanges: ['BSE'], ...over } as typeof ipos.$inferInsert)
        .returning({ id: ipos.id });
      ids.push(row.id);
    };
    await add('open', { status: 'OPEN', closeDate: day(2) });
    await add('upcoming', { status: 'UPCOMING' });
    await add('closed-recent', { status: 'CLOSED', closeDate: day(-3) });
    await add('closed-old', { status: 'LISTED', closeDate: day(-30) });
    await add('other-board', { status: 'OPEN', closeDate: day(2), listingExchanges: ['NSE'] });
    const now = (await listRankRules()).find((r) => r.ruleSet === 'BSE_SME' && r.fieldGroup === 'date')!.tiers as string[][];
    const tiers = [['CHITTORGARH'], ...now.map((t) => t.filter((s) => s !== 'CHITTORGARH')).filter((t) => t.length)];
    const out = await previewRankRuleEdit({ ruleSet: 'BSE_SME', fieldGroup: 'date', tiers, expectedOldTiers: now }, reason);
    expect(out.issues).toEqual([]);
    const mine = out.affected!.names.filter((n) => n.startsWith(tag)).sort();
    expect(mine).toEqual([`${tag} closed-recent`, `${tag} open`, `${tag} upcoming`]);
    expect(out.affected!.total).toBeGreaterThanOrEqual(3);
  });

  test('G4: the list of changes is newest first and carries old, new, admin, reason and time', async () => {
    const row = (await listRankRules()).find((r) => r.ruleSet === 'BSE_MAINBOARD' && r.fieldGroup === 'price')!;
    const tiers = (row.tiers as string[][]).slice();
    [tiers[0], tiers[1]] = [tiers[1], tiers[0]];
    await saveRankRuleEdit({ ruleSet: row.ruleSet, fieldGroup: row.fieldGroup, tiers, expectedOldTiers: row.tiers }, `${reason} again`, admin);
    const mine = (await listRankRuleChanges()).filter((c) => c.changedBy === who);
    expect(mine.length).toBeGreaterThanOrEqual(2);
    expect(mine[0]).toMatchObject({ ruleSet: 'BSE_MAINBOARD', fieldGroup: 'price', reason: `${reason} again`, oldOrder: row.tiers, newOrder: tiers, companyName: null });
    expect(Date.parse(mine[0].changedAt)).toBeGreaterThanOrEqual(Date.parse(mine[1].changedAt));
  });
});
