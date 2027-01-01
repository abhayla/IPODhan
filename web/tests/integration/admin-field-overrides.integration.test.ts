/**
 * W10 (designlog D31): admin field overrides against a real database. Overrides are saved per IPO
 * per field with a reason, previewed first, listed, replaced, removed, and never touch `ipos`.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { auditLogs, ipoFieldOverrides, ipoSourceRows, ipos, writePathRuleChanges } from '@ipodhan/shared/db/schema';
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

  const req = (over: object = {}) => ({
    fieldKey: 'ipos.open_date',
    decision: 'ADMIN_WINS' as const,
    value: '2026-12-22',
    reason: 'NSE notice moved the opening date',
    ipoIds: ids,
    ...over,
  });
  const adminRows = (ipoId: string) =>
    getDb().select().from(ipoSourceRows).where(and(eq(ipoSourceRows.ipoId, ipoId), eq(ipoSourceRows.sourceType, 'ADMIN')));

  test('refuses a short reason and a bad date, saving nothing', async () => {
    expect((await saveOverrides(req({ reason: 'too short' }), tag)).issues[0].code).toBe('OVERRIDE_REASON_SHORT');
    expect((await saveOverrides(req({ value: '22/12' }), tag)).issues[0].code).toBe('OVERRIDE_VALUE_REJECTED');
    expect((await listOverrides({ ipoId: ids[0] })).length).toBe(0);
    expect((await adminRows(ids[0])).length).toBe(0);
  });

  test('refuses a field the editor does not know', async () => {
    expect((await buildPreview(req({ fieldKey: 'ipos.not_a_column' }))).issues[0].code).toBe('OVERRIDE_FIELD_INVALID');
  });

  test('group value save files one ADMIN source row per IPO and holds no value itself; ipos untouched', async () => {
    const pre = await buildPreview(req());
    expect(pre.rows.map((r) => r.change)).toEqual(['NEW_OVERRIDE', 'NEW_OVERRIDE']);
    expect((await saveOverrides(req(), tag)).saved).toBe(2);
    const rows = await getDb().select().from(ipoFieldOverrides).where(inArray(ipoFieldOverrides.ipoId, ids));
    expect(rows.length).toBe(2);
    expect(new Set(rows.map((r) => r.batchId)).size).toBe(1);
    expect(rows[0].batchId).not.toBeNull();
    expect(rows.every((r) => r.createdBy === tag && r.decision === 'ADMIN_WINS' && r.adminSourceRowId && r.sourceOrder === null)).toBe(true);
    const [claim] = await adminRows(ids[0]);
    expect(claim.id).toBe(rows.find((r) => r.ipoId === ids[0])!.adminSourceRowId);
    expect((claim.fields as Record<string, { value: string; reason: string }>).open_date.value).toBe('2026-12-22');
    const [ipo] = await getDb().select({ open: ipos.openDate }).from(ipos).where(eq(ipos.id, ids[0]));
    expect(ipo.open).toBeNull();
  });

  test('same decision again is NO_CHANGE; a new value replaces the claim in place', async () => {
    expect((await saveOverrides(req(), tag)).saved).toBe(0);
    expect((await saveOverrides(req({ value: '2026-12-23', ipoIds: [ids[0]] }), tag)).saved).toBe(1);
    const [o] = await listOverrides({ ipoId: ids[0], fieldKey: 'ipos.open_date' });
    expect((o.adminFields as Record<string, { value: string }>).open_date.value).toBe('2026-12-23');
    expect((await adminRows(ids[0])).length).toBe(1);
  });

  test('a source-order decision stores no value and no ADMIN row', async () => {
    const order = req({ fieldKey: 'ipos.close_date', decision: 'SOURCE_ORDER', value: undefined, sourceOrder: ['BSE', 'CHITTORGARH'], ipoIds: [ids[0]] });
    expect((await saveOverrides({ ...order, sourceOrder: ['ADMIN'] }, tag)).issues[0].code).toBe('OVERRIDE_ORDER_INVALID');
    expect((await saveOverrides(order, tag)).saved).toBe(1);
    const [o] = await listOverrides({ ipoId: ids[0], fieldKey: 'ipos.close_date' });
    expect(o.decision).toBe('SOURCE_ORDER');
    expect(o.sourceOrder).toEqual(['BSE', 'CHITTORGARH']);
    expect(o.adminFields).toBeNull();
    expect((await adminRows(ids[0])).length).toBe(1);
  });

  test('switching ADMIN_WINS to a source order retires that field\'s ADMIN row (and only that field\'s)', async () => {
    const adminFor = async (col: string) =>
      (await adminRows(ids[0])).filter((r) => r.link === `admin://admin-override-ipos-${col}`);
    expect((await saveOverrides(req({ fieldKey: 'ipos.listing_date', value: '2026-12-30', ipoIds: [ids[0]] }), tag)).saved).toBe(1);
    expect((await adminFor('listing_date')).length).toBe(1);
    const order = req({ fieldKey: 'ipos.listing_date', decision: 'SOURCE_ORDER', value: undefined, sourceOrder: ['BSE', 'CHITTORGARH'], ipoIds: [ids[0]] });
    expect((await saveOverrides(order, tag)).saved).toBe(1);
    expect((await adminFor('listing_date')).length).toBe(0);
    const [o] = await listOverrides({ ipoId: ids[0], fieldKey: 'ipos.listing_date' });
    expect(o.decision).toBe('SOURCE_ORDER');
    expect((await adminFor('open_date')).length).toBe(1);
  });

  test('per-IPO view shows the decision; remove clears it and the ADMIN row with it', async () => {
    const view = await ipoFieldView(ids[1]);
    const f = view!.fields.find((x) => x.key === 'ipos.open_date')!;
    expect(f.override?.decision).toBe('ADMIN_WINS');
    expect(f.override?.value).toBe('2026-12-22');
    expect(f.winner).toBeNull();
    expect((await removeOverride(ids[1], 'ipos.open_date', 'short')).removed).toBe(0);
    expect((await ipoFieldView(ids[1]))!.fields.find((x) => x.key === 'ipos.open_date')!.override).not.toBeNull();
    expect((await removeOverride(ids[1], 'ipos.open_date', 'entered on the wrong IPO, removing it', tag)).removed).toBe(1);
    const logged = await getDb().select().from(auditLogs).where(and(eq(auditLogs.ipoId, ids[1]), eq(auditLogs.actionType, 'FIELD_OVERRIDE_REMOVED')));
    expect(logged.length).toBe(1);
    expect((logged[0].details as { reason: string }).reason).toBe('entered on the wrong IPO, removing it');
    expect((await ipoFieldView(ids[1]))!.fields.find((x) => x.key === 'ipos.open_date')!.override).toBeNull();
    expect((await adminRows(ids[1])).length).toBe(0);
  });

  test('rule change record needs a reason and a real change', async () => {
    const base = { ruleSet: 'NSE_SME', changedBy: tag, reason: 'BSE feed unreliable lately', oldOrder: ['NSE'], newOrder: ['CHITTORGARH', 'NSE'] };
    expect((await recordRuleChange({ ...base, reason: 'no' })).issues.length).toBe(1);
    expect((await recordRuleChange(base)).issues.length).toBe(0);
    const rows = await getDb().select().from(writePathRuleChanges).where(and(eq(writePathRuleChanges.changedBy, tag), isNull(writePathRuleChanges.ipoId)));
    expect(rows.length).toBe(1);
  });
});

describe('source-order changes are recorded and pass the board check (W8-06, requirement 8.7)', () => {
  const who = `${tag}-src`;
  const sme: Record<'nse' | 'bse', string> = { nse: '', bse: '' };
  let main = '';
  const why = 'Exchange page carries the corrected band';
  const order = (over: object = {}) => ({
    fieldKey: 'ipos.price_range_max',
    decision: 'SOURCE_ORDER' as const,
    sourceOrder: ['CHITTORGARH', 'RHP'],
    reason: why,
    ipoIds: [main],
    ...over,
  });
  const changes = (ipoId: string) =>
    getDb().select().from(writePathRuleChanges).where(eq(writePathRuleChanges.ipoId, ipoId)).orderBy(writePathRuleChanges.changedAt);

  beforeAll(async () => {
    const db = getDb();
    const add = async (n: string, segment: 'MAINBOARD' | 'SME', listingExchanges: ('NSE' | 'BSE')[]) => {
      const [row] = await db
        .insert(ipos)
        .values({ companyName: `${who} ${n} Ltd`, slug: `${who}-${n}`, status: 'UPCOMING', segment, offeringType: 'IPO', listingExchanges } as typeof ipos.$inferInsert)
        .returning({ id: ipos.id });
      return row.id;
    };
    main = await add('main', 'MAINBOARD', ['NSE', 'BSE']);
    sme.nse = await add('nse-sme', 'SME', ['NSE']);
    sme.bse = await add('bse-sme', 'SME', ['BSE']);
  });

  afterAll(async () => {
    const db = getDb();
    await db.delete(writePathRuleChanges).where(inArray(writePathRuleChanges.ipoId, [main, sme.nse, sme.bse]));
    await db.delete(ipos).where(inArray(ipos.id, [main, sme.nse, sme.bse]));
  });

  test('G2: an SME IPO refuses the other exchange, and a group with one bad IPO saves nothing', async () => {
    for (const [ipoId, wrong] of [[sme.nse, 'BSE'], [sme.bse, 'NSE']] as const) {
      const req = order({ ipoIds: [ipoId], sourceOrder: [wrong, 'RHP'] });
      expect((await buildPreview(req)).issues.map((i) => i.message).join()).toMatch(new RegExp(`${wrong} is not a source`));
      expect((await saveOverrides(req, who)).saved).toBe(0);
    }
    expect((await saveOverrides(order({ ipoIds: [main, sme.nse], sourceOrder: ['BSE', 'RHP'] }), who)).saved).toBe(0);
    expect(await listOverrides({ ipoId: main })).toHaveLength(0);
    expect(await changes(main)).toHaveLength(0);
    expect((await buildPreview(order({ ipoIds: [sme.nse], sourceOrder: ['NSE', 'RHP'] }))).issues).toEqual([]);
  });

  test('G1: a first, a replaced and a removed order are each recorded with old, new, admin, reason and time', async () => {
    await saveOverrides(order(), who, 'id-7');
    await saveOverrides(order({ sourceOrder: ['RHP', 'CHITTORGARH'] }), who, 'id-7');
    await removeOverride(main, 'ipos.price_range_max', why, who, 'id-7');
    const log = await changes(main);
    expect(log).toHaveLength(3);
    const table = log[0].oldOrder as string[][];
    expect(table.at(-1)).toEqual(['LEGACY']);
    expect(log.map((l) => l.newOrder)).toEqual([['CHITTORGARH', 'RHP'], ['RHP', 'CHITTORGARH'], table]);
    expect(log[1].oldOrder).toEqual(['CHITTORGARH', 'RHP']);
    expect(log[2].oldOrder).toEqual(['RHP', 'CHITTORGARH']);
    for (const l of log) {
      expect(l).toMatchObject({ fieldKey: 'ipos.price_range_max', fieldGroup: 'price', ruleSet: 'NSE_MAINBOARD', reason: why, changedBy: `${who} (id-7)` });
      expect(l.changedAt).toBeInstanceOf(Date);
    }
  });

  test('G1: an admin value that replaces a source order records the order that went', async () => {
    await saveOverrides(order({ fieldKey: 'ipos.open_date' }), who);
    await saveOverrides(order({ fieldKey: 'ipos.open_date', decision: 'ADMIN_WINS', sourceOrder: undefined, value: '2026-12-22' }), who);
    const log = (await changes(main)).filter((l) => l.fieldKey === 'ipos.open_date');
    expect(log.map((l) => l.newOrder)).toEqual([['CHITTORGARH', 'RHP'], ['ADMIN']]);
    expect(log[1].oldOrder).toEqual(['CHITTORGARH', 'RHP']);
    await removeOverride(main, 'ipos.open_date', why, who);
    // Removing a typed value changes no source order, so nothing more is recorded.
    expect((await changes(main)).filter((l) => l.fieldKey === 'ipos.open_date')).toHaveLength(2);
  });
});
