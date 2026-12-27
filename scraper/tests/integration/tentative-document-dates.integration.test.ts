// Group 5: refund, shares-credited and basis-of-allotment dates from the offer document.
// Spec L38, L51 (documents are the third source), L52 (tentative date counts only while the IPO's current close and
// allotment dates equal the document's), L211 case 5; ruling_w7_dates (basis is compared too; close must be known on
// both sides and equal; allotment/basis compared when both sides have them, a blank neither passes nor fails);
// ruling_refund_credit_dates (a different Chittorgarh date is flagged).
import { beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import * as H from './live-save-harness';

let env: H.Env;
beforeAll(async () => { env = await H.load(); });

const D = H.CG_DATES;
const DOC = { open_date: D.open, close_date: D.close, basis_of_allotment_date: D.allotment, refund_date: '2026-09-03', credit_date: '2026-09-03' };
const BAND = { price_band_floor: 100, price_band_cap: 105 };
const doc = (i: H.Ipo, over: Record<string, unknown> = {}) => H.docSource(env, i, { ...BAND, ...DOC, ...over }, 'RHP');
const COLS = [['refund', '2026-09-03'], ['credit', '2026-09-03'], ['basis', D.allotment]] as const;
const flags = async (i: H.Ipo) => ((await env.db.execute(sql`select count(*)::int as n from data_conflicts where ipo_id = ${i.id}::uuid and field_name in ('initiationOfRefundsDate','initiation_of_refunds_date')`)).rows[0] as any).n;

for (const t of ['MB', 'NSE', 'BSE'] as H.Type[]) describe(t, () => {
  const same = () => H.seedCg(env, t, { allotmentDate: D.allotment });
  for (const [col, value] of COLS) {
    it(`[L51 L211] ${col} date: saved from the document when no exchange states one and the schedule has not moved`, async () => {
      const ipo = await same();
      await doc(ipo);
      expect((await H.stored(env, ipo))[col]).toBe(value);
    });
  }
  it('[L52] refund date: document saved when the IPO has no allotment date yet (a blank neither passes nor fails)', async () => {
    const ipo = await H.seedCg(env, t);
    await doc(ipo);
    expect((await H.stored(env, ipo)).refund).toBe('2026-09-03');
  });
  for (const [why, seed] of [
    ['the close date moved', () => H.seedCg(env, t, { closeDate: '2026-09-01', allotmentDate: D.allotment })],
    ['the allotment date moved', () => H.seedCg(env, t, { allotmentDate: '2026-09-04' })],
    ['the IPO close date is unknown', () => H.seedCg(env, t, { closeDate: null, allotmentDate: D.allotment })],
  ] as const) {
    for (const col of ['refund', 'credit'] as const) {
      it(`[L52] ${col} date: the document date is NOT saved when ${why}`, async () => {
        const ipo = await seed();
        await doc(ipo);
        const s = await H.stored(env, ipo);
        expect({ date: s[col], documentRead: s.band[1] }).toEqual({ date: null, documentRead: expect.anything() });
      });
    }
  }
  it('[L52] refund date: after the close date moved, the next source (CG) is used', async () => {
    const ipo = await H.seedCg(env, t, { closeDate: '2026-09-01', allotmentDate: D.allotment });
    await doc(ipo);
    await H.cgStructure(env, ipo);
    expect((await H.stored(env, ipo)).refund).toBe(D.refund);
  });
  for (const cgFirst of [true, false]) {
    it(`[L38 L52] refund date: schedule unchanged, document beats Chittorgarh (${cgFirst ? 'CG' : 'document'} arrives first)`, async () => {
      const ipo = await same();
      const steps = [() => H.cgStructure(env, ipo), () => doc(ipo)];
      for (const s of cgFirst ? steps : steps.reverse()) await s();
      expect((await H.stored(env, ipo)).refund).toBe('2026-09-03');
    });
    it(`[L52] refund date: a different Chittorgarh date is flagged (${cgFirst ? 'CG' : 'document'} arrives first)`, async () => {
      const ipo = await same();
      const steps = [() => H.cgStructure(env, ipo), () => doc(ipo)];
      for (const s of cgFirst ? steps : steps.reverse()) await s();
      expect(await flags(ipo)).toBeGreaterThan(0);
    });
  }
  it('[L51 L211] refund date: the document never replaces an exchange-stated date (stored value seeded as NSE/BSE)', async () => {
    const ipo = await H.seedCg(env, t, { allotmentDate: D.allotment }, { initiationOfRefundsDate: '2026-09-04' });
    const { FieldSourcesRepository } = await import('@ipodhan/shared');
    await new FieldSourcesRepository(env.db, env.redis as never).trackFieldUpdate({ ipoId: ipo.id, tableName: 'ipo_details', fieldName: 'initiationOfRefundsDate', source: (t === 'BSE' ? 'BSE' : 'NSE') as never });
    await doc(ipo);
    expect((await H.stored(env, ipo)).refund).toBe('2026-09-04');
  });
  it('[L52] dates saved while the allotment date was blank are removed when a different one is stated later', async () => {
    const ipo = await H.seedCg(env, t);
    await doc(ipo);
    expect((await H.stored(env, ipo)).basis).toBe(D.allotment);
    await env.db.execute(sql`update ipos set allotment_date = '2026-09-04' where id = ${ipo.id}::uuid`);
    await H.nseSource(env, ipo, { open: D.open, close: D.close });
    const s = await H.stored(env, ipo);
    expect({ refund: s.refund, credit: s.credit, basis: s.basis }).toEqual({ refund: null, credit: null, basis: null });
  });
});
