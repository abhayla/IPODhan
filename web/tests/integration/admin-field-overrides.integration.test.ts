/**
 * W10 (designlog D31): admin field overrides against a real database. Overrides are saved per IPO
 * per field with a reason, previewed first, listed, replaced, removed, and never touch `ipos`.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { ipoFieldOverrides, ipos, writePathRuleChanges } from '@ipodhan/shared/db/schema';
import { buildPreview, ipoFieldView, listOverrides, recordRuleChange, removeOverride, saveOverrides } from '@/lib/admin/field-overrides';

const tag = `w10-${Date.now()}`;
const ids: string[] = [];

describe('admin field overrides', () => {
  beforeAll(async () => {
    const db = getDb();
    for (const n of ['a', 'b']) {
      const [row] = await db
        .insert(ipos)
        .values({ companyName: `${tag} ${n} Ltd`, slug: `${tag}-${n}`, status: 'UPCOMING', segment: 'MAINBOARD', offeringType: 'IPO' } as typeof ipos.$inferInsert)
        .returning({ id: ipos.id });
      ids.push(row.id);
    }
  });

  afterAll(async () => {
    const db = getDb();
    await db.delete(ipos).where(inArray(ipos.id, ids));
    await db.delete(writePathRuleChanges).where(eq(writePathRuleChanges.changedBy, tag));
  });

  const req = (over: object = {}) => ({ fieldKey: 'ipos.open_date', value: '2026-12-22', reason: 'NSE notice moved the opening date', ipoIds: ids, ...over });

  test('refuses a short reason and a bad date, saving nothing', async () => {
    expect((await saveOverrides(req({ reason: 'x' }), tag)).issues[0].code).toBe('OVERRIDE_REASON_SHORT');
    expect((await saveOverrides(req({ value: '22/12/2026' }), tag)).issues[0].code).toBe('OVERRIDE_DATE_INVALID');
    expect((await listOverrides({ ipoId: ids[0] })).length).toBe(0);
  });

  test('refuses a field the editor does not know', async () => {
    expect((await buildPreview(req({ fieldKey: 'ipos.not_a_column' }))).issues[0].code).toBe('OVERRIDE_FIELD_INVALID');
  });

  test('group save writes one row per IPO, same batch, and leaves ipos untouched', async () => {
    const pre = await buildPreview(req());
    expect(pre.rows.map((r) => r.change)).toEqual(['NEW_OVERRIDE', 'NEW_OVERRIDE']);
    expect((await saveOverrides(req(), tag)).saved).toBe(2);
    const rows = await getDb().select().from(ipoFieldOverrides).where(inArray(ipoFieldOverrides.ipoId, ids));
    expect(rows.length).toBe(2);
    expect(new Set(rows.map((r) => r.batchId)).size).toBe(1);
    expect(rows[0].batchId).not.toBeNull();
    expect(rows.every((r) => r.createdBy === tag && r.reason.length > 10)).toBe(true);
    const [ipo] = await getDb().select({ open: ipos.openDate }).from(ipos).where(eq(ipos.id, ids[0]));
    expect(ipo.open).toBeNull();
  });

  test('same value again is NO_CHANGE; a new value replaces the override', async () => {
    expect((await saveOverrides(req(), tag)).saved).toBe(0);
    expect((await saveOverrides(req({ value: '2026-12-23', ipoIds: [ids[0]] }), tag)).saved).toBe(1);
    const [o] = await listOverrides({ ipoId: ids[0], fieldKey: 'ipos.open_date' });
    expect(o.value).toBe('2026-12-23');
    expect(o.createdBy).toBe(tag);
  });

  test('per-IPO view shows the override and no winner yet; remove clears it', async () => {
    const view = await ipoFieldView(ids[1]);
    const f = view!.fields.find((x) => x.key === 'ipos.open_date')!;
    expect(f.override?.value).toBe('2026-12-22');
    expect(f.winner).toBeNull();
    expect(await removeOverride(ids[1], 'ipos.open_date')).toBe(1);
    expect((await ipoFieldView(ids[1]))!.fields.find((x) => x.key === 'ipos.open_date')!.override).toBeNull();
  });

  test('rule change record needs a reason and a real change', async () => {
    const base = { ruleSet: 'NSE_SME', changedBy: tag, reason: 'BSE feed unreliable', oldOrder: ['NSE'], newOrder: ['CHITTORGARH', 'NSE'] };
    expect((await recordRuleChange({ ...base, reason: 'no' })).issues.length).toBe(1);
    expect((await recordRuleChange(base)).issues.length).toBe(0);
    const rows = await getDb().select().from(writePathRuleChanges).where(eq(writePathRuleChanges.changedBy, tag));
    expect(rows.length).toBe(1);
  });
});
