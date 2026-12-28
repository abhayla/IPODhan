// Group 1: price band, lot size and open date on UPCOMING and OPEN IPOs, and the one-day difference.
// Spec: docs/modules/write-path-spec.md (L = line). L23 S6, L33 one order per IPO, L37 dates, L41 band/lot, L99 D15,
// L207 case 1, L208 case 2.
import { beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import * as H from './live-save-harness';

let env: H.Env;
beforeAll(async () => { env = await H.load(); });

type S = 'NSE' | 'BSE' | 'DOC' | 'CG';
const ORDER: Record<H.Type, S[]> = { MB: ['NSE', 'BSE', 'DOC', 'CG'], NSE: ['NSE', 'DOC', 'CG'], BSE: ['BSE', 'DOC', 'CG'] };
const PHASES: H.Phase[] = ['UPCOMING', 'OPEN'];
type Field = 'price band' | 'lot size' | 'open date';

const values = (f: Field, t: H.Type, p: H.Phase) => f === 'price band' ? { hi: [100, 105], lo: [102, 107] }
  : f === 'lot size' ? { hi: H.base(t).lot, lo: t === 'MB' ? 130 : 1600 }
  : { hi: H.window(p).open, lo: H.day(p === 'UPCOMING' ? 5 : -6) };

async function feed(ipo: H.Ipo, s: S, f: Field, v: any) {
  const w = H.window(ipo.phase);
  if (s === 'DOC') {
    return H.docSource(env, ipo, f === 'price band' ? { price_band_floor: v[0], price_band_cap: v[1] }
      : f === 'lot size' ? { price_band_floor: 100, price_band_cap: 105, lot_size: v } : { open_date: v, close_date: w.close }, 'PRICE_BAND_AD');
  }
  const vals = f === 'price band' ? { floor: v[0], cap: v[1] } : f === 'lot size' ? { lot: v } : { open: v };
  return s === 'NSE' ? H.nseSource(env, ipo, vals) : s === 'BSE' ? H.bseSource(env, ipo, vals) : H.cgSource(env, ipo, vals);
}
const read = async (ipo: H.Ipo, f: Field) => { const s = await H.stored(env, ipo); return f === 'price band' ? s.band : f === 'lot size' ? s.lot : s.open; };

for (const t of ['MB', 'NSE', 'BSE'] as H.Type[]) describe(t, () => {
  for (const p of PHASES) for (const f of ['price band', 'lot size', 'open date'] as Field[]) {
    const line = f === 'open date' ? 'L37 L207' : f === 'price band' ? 'L41 L207' : 'L41 L23';
    const srcs = ORDER[t].filter((s) => !(f === 'lot size' && s === 'CG')); // the CG list record carries no lot
    const own = t === 'MB' ? { designatedExchange: 'NSE' } : undefined;
    for (let i = 0; i < srcs.length; i++) for (let j = i + 1; j < srcs.length; j++) for (const lowFirst of [true, false]) {
      const hi = srcs[i], lo = srcs[j];
      it(`[${line}] ${f}, ${p}: ${lowFirst ? `${lo} first, then ${hi}` : `${hi} first, then ${lo}`}: ${hi} value is stored`, async () => {
        const v = values(f, t, p);
        const ipo = await H.seedIpo(env, t, p, {}, own);
        const steps: Array<[S, any]> = lowFirst ? [[lo, v.lo], [hi, v.hi]] : [[hi, v.hi], [lo, v.lo]];
        const reports: unknown[] = [];
        for (const [s, x] of steps) reports.push(await feed(ipo, s, f, x));
        expect(await read(ipo, f), H.held(reports)).toEqual(v.hi);
      });
    }
  }
  // D26 (L37, L208): one day apart, the higher source still wins. 'close date' is run too: same rule row.
  const exch: S = t === 'BSE' ? 'BSE' : 'NSE';
  for (const p of PHASES) for (const col of ['open', 'close'] as const) for (const other of ORDER[t].filter((s) => s !== exch && !(col === 'close' && s === 'DOC'))) for (const exchFirst of [true, false]) {
    it(`[L37 L208] ${col} date one day apart, ${p}: ${exchFirst ? `${exch} first, then ${other}` : `${other} first, then ${exch}`}: ${exch} date is stored`, async () => {
      const ipo = await H.seedIpo(env, t, p);
      const w = H.window(p);
      const right = w[col], near = H.day(Math.round((Date.parse(right) - Date.parse(H.day(0))) / 86_400_000) - 1);
      const put = async (s: S, d: string) => {
        if (col === 'open') return feed(ipo, s, 'open date', d);
        return s === 'NSE' ? H.nseSource(env, ipo, { close: d }) : s === 'BSE' ? H.bseSource(env, ipo, { close: d }) : H.cgSource(env, ipo, { close: d });
      };
      const reports: unknown[] = [];
      for (const [s, d] of exchFirst ? [[exch, right], [other, near]] : [[other, near], [exch, right]]) reports.push(await put(s as S, d));
      expect((await H.stored(env, ipo))[col], H.held(reports)).toBe(right);
    });
  }

  // Coordinator ruling on OD-85 (28 Dec 2026): the exchange's own revision is not held as another record.
  it(`[OD-85] ${exch}: a revised price band from the same exchange replaces the old one and is flagged`, async () => {
    const ipo = await H.seedIpo(env, t, 'UPCOMING');
    const reports = [await feed(ipo, exch, 'price band', [100, 105]), await feed(ipo, exch, 'price band', [101, 106])];
    expect((await H.stored(env, ipo)).band, H.held(reports)).toEqual([101, 106]);
    const flags = await env.db.execute(sql`select 1 from data_conflicts where ipo_id = ${ipo.id}::uuid and field_name = 'priceRangeMin'`);
    expect(flags.rows.length).toBeGreaterThan(0);
  });

  // Rulings 1 and 4: without the own key AND a matching name or CIN, the exchange's new value is not a revision.
  it(`[OD-85] ${exch}: a record under another company name, bound by symbol alone, cannot replace the live band`, async () => {
    const ipo = await H.seedIpo(env, t, 'OPEN', { priceRangeMin: 100, priceRangeMax: 105 });
    const { FieldSourcesRepository } = await import('@ipodhan/shared');
    const repo = new FieldSourcesRepository(env.db, env.redis as never);
    for (const fieldName of ['priceRangeMin', 'priceRangeMax']) await repo.trackFieldUpdate({ ipoId: ipo.id, tableName: 'ipos', fieldName, source: exch as never });
    await feed({ ...ipo, name: 'Marrow Foods Limited' }, exch, 'price band', [200, 210]);
    expect((await H.stored(env, ipo)).band).toEqual([100, 105]);
  });

  it(`[OD-85] ${exch}: a key hit under another company name cannot replace the lot`, async () => {
    const ipo = await H.seedIpo(env, t, 'UPCOMING');
    const lot = H.base(t).lot;
    await feed(ipo, exch, 'lot size', lot);
    await feed({ ...ipo, name: 'Marrow Foods Limited' }, exch, 'lot size', values('lot size', t, 'UPCOMING').lo as number);
    expect((await H.stored(env, ipo)).lot).toBe(lot);
  });

  it(`[OD-85] ${exch}: its own lot revision under the same name replaces the lot`, async () => {
    const ipo = await H.seedIpo(env, t, 'UPCOMING');
    const lot = H.base(t).lot;
    const next = values('lot size', t, 'UPCOMING').lo as number;
    const reports = [await feed(ipo, exch, 'lot size', lot), await feed(ipo, exch, 'lot size', next)];
    expect((await H.stored(env, ipo)).lot, H.held(reports)).toBe(next);
  });

  it(`[D203] a document refund date is removed when ${exch} then moves the close date`, async () => {
    const ipo = await H.seedIpo(env, t, 'OPEN');
    const w = H.window('OPEN');
    const exchange = (close: string) => (exch === 'BSE' ? H.bseSource : H.nseSource)(env, ipo, { close });
    await exchange(w.close);
    await H.docSource(env, ipo, { price_band_floor: 100, price_band_cap: 105, open_date: w.open, close_date: w.close, refund_date: H.day(8) }, 'RHP');
    expect((await H.stored(env, ipo)).refund).toBe(H.day(8));
    await exchange(H.day(5));
    const after = await H.stored(env, ipo);
    expect({ close: after.close, refund: after.refund }).toEqual({ close: H.day(5), refund: null });
  });
});

// A pair must stay in order when only one of the two incoming dates wins over its holder (D203 fix 1).
describe('open and close dates held by different sources', () => {
  for (const closeHolder of ['NSE', 'ADMIN'] as const) {
    it(`a lower source cannot move the open date past a close date held by ${closeHolder}`, async () => {
      const ipo = await H.seedIpo(env, 'MB', 'OPEN', { openDate: H.day(-5), closeDate: H.day(-2) });
      const { FieldSourcesRepository } = await import('@ipodhan/shared');
      const repo = new FieldSourcesRepository(env.db, env.redis as never);
      await repo.trackFieldUpdate({ ipoId: ipo.id, tableName: 'ipos', fieldName: 'openDate', source: 'CHITTORGARH' as never });
      await repo.trackFieldUpdate({ ipoId: ipo.id, tableName: 'ipos', fieldName: 'closeDate', source: closeHolder as never });
      await (closeHolder === 'ADMIN' ? H.nseSource : H.bseSource)(env, ipo, { open: H.day(-1), close: H.day(3) });
      const s = await H.stored(env, ipo);
      expect({ open: s.open, close: s.close }).toEqual({ open: H.day(-5), close: H.day(-2) });
    });
  }
});

// Warnings W1, W2 and W4 on PR 2398 (coordinator rulings of 28 Dec 2026).
describe('same-IPO proof and date pairs, two exchanges', () => {
  const t: H.Type = 'MB';
  const stranger = (ipo: H.Ipo): H.Ipo => ({ ...ipo, name: H.inventName().name });
  const openFlags = async (ipo: H.Ipo, field: string) =>
    (await env.db.execute(sql`select 1 from data_conflicts where ipo_id = ${ipo.id}::uuid and field_name = ${field}`)).rows.length;
  const bseHolds = async (phase: H.Phase) => {
    const ipo = await H.seedIpo(env, t, phase);
    await H.bseSource(env, ipo, {});
    return ipo;
  };

  for (const p of PHASES) {
    it(`[W4] ${p}: NSE without proof cannot replace BSE's band, lot or dates; the difference is flagged`, async () => {
      const ipo = await bseHolds(p);
      const before = await H.stored(env, ipo);
      const w = H.window(p);
      // Twice: the second cycle hits the key the first one recorded, and must still find no proof.
      const other = stranger(ipo);
      for (let cycle = 0; cycle < 2; cycle++) await H.nseSource(env, other, { floor: 200, cap: 210, lot: 70, open: H.day(p === 'UPCOMING' ? 9 : -2), close: H.day(p === 'UPCOMING' ? 12 : 5) });
      const after = await H.stored(env, ipo);
      expect([after.band, after.lot, after.open, after.close]).toEqual([before.band, before.lot, w.open, w.close]);
      expect(await openFlags(ipo, 'priceRangeMin')).toBeGreaterThan(0);
    });

    it(`[W1] ${p}: an FPO record with the same name and symbol cannot replace BSE's band, lot or dates`, async () => {
      const ipo = await bseHolds(p);
      const before = await H.stored(env, ipo);
      // Twice: the first must not turn the row into one the second can prove itself against.
      for (let cycle = 0; cycle < 2; cycle++) await H.nseSource(env, ipo, { issueType: 'FPO', floor: 101, cap: 106, lot: 141, open: H.day(p === 'UPCOMING' ? 9 : -2), close: H.day(p === 'UPCOMING' ? 12 : 5) });
      const after = await H.stored(env, ipo);
      expect([after.band, after.lot, after.open, after.close]).toEqual([before.band, before.lot, before.open, before.close]);
      const kind = await env.db.execute(sql`select offering_type from ipos where id = ${ipo.id}::uuid`);
      expect(kind.rows[0].offering_type).toBe('IPO');
    });

    it(`[W2] ${p}: a record with only an open date does not take that one date from another source's pair`, async () => {
      const ipo = await bseHolds(p);
      await H.nseSource(env, ipo, { open: H.day(p === 'UPCOMING' ? 9 : -2), close: '' });
      const after = await H.stored(env, ipo);
      expect([after.open, after.close]).toEqual([H.window(p).open, H.window(p).close]);
    });
  }


  // The proof compares names, so an unproven record must not rename the row, whoever holds the name.
  for (const holder of ['CHITTORGARH', null]) {
    it(`[W4] a name held by ${holder ?? 'no source'} is not replaced, so the second cycle still finds no proof`, async () => {
      const ipo = await H.seedIpo(env, t, 'UPCOMING', { priceRangeMin: 100, priceRangeMax: 105 });
      const { FieldSourcesRepository } = await import('@ipodhan/shared');
      const repo = new FieldSourcesRepository(env.db, env.redis as never);
      for (const fieldName of ['priceRangeMin', 'priceRangeMax']) await repo.trackFieldUpdate({ ipoId: ipo.id, tableName: 'ipos', fieldName, source: 'BSE' as never });
      if (holder) await repo.trackFieldUpdate({ ipoId: ipo.id, tableName: 'ipos', fieldName: 'companyName', source: holder as never });
      const other = stranger(ipo);
      for (let cycle = 0; cycle < 2; cycle++) await H.nseSource(env, other, { floor: 120, cap: 126, lot: 115 });
      expect((await H.stored(env, ipo)).band).toEqual([100, 105]);
      const row = await env.db.execute(sql`select company_name from ipos where id = ${ipo.id}::uuid`);
      expect(row.rows[0].company_name).toBe(ipo.name);
    });
  }
});
