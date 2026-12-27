// Group 3: every source's answer is saved separately, the losing one too.
// Spec L19 S2 (one row per source per IPO, ipo_source_rows), L20 S3, L94 D4/D34 (one final row says which source
// won), L209 case 3. The layout inside `fields` is not fixed by the spec, so a test only asks that the source's
// own row holds its own value somewhere.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { saveSourceRow } from '@ipodhan/shared/write-path';
import * as H from './source-rows-harness';

let env: H.Env;
beforeAll(async () => { env = await H.load(); });
// This step shares one database with the other integration files, and some count every IPO row.
afterAll(async () => { await env.db.execute(sql`truncate table ipos cascade`); });

const TYPE_OF: Record<string, string[]> = { NSE: ['NSE'], BSE: ['BSE'], CG: ['CHITTORGARH'], AD: ['ADVERT'], RHP: ['RHP'], DRHP: ['DRHP'] };
const BAND = { price_band_floor: 100, price_band_cap: 105 };

interface Src { name: 'NSE' | 'BSE' | 'CG' | 'AD' | 'RHP' | 'DRHP'; holds: Array<string | number>; feed: (i: H.Ipo) => Promise<unknown> }
interface Case { field: string; seed: (t: H.Type) => Promise<H.Ipo>; sources: (t: H.Type) => Src[] }

const closed = (t: H.Type) => H.seedIpo(env, t, 'CLOSED');
const ad = (fields: Record<string, unknown>) => (i: H.Ipo) => H.docSource(env, i, { ...BAND, ...fields }, 'PRICE_BAND_AD');
const rhp = (fields: Record<string, unknown>) => (i: H.Ipo) => H.docSource(env, i, { ...BAND, ...fields }, 'RHP');
const lotOf = (t: H.Type, i: number) => (t === 'MB' ? [136, 138, 142] : [1311, 1322, 1333])[i];
const exchanges = (t: H.Type, nse: Src, bse: Src): Src[] => t === 'MB' ? [nse, bse] : t === 'NSE' ? [nse] : [bse];

const CASES: Case[] = [
  { field: 'price band', seed: closed, sources: (t) => [
    ...exchanges(t, { name: 'NSE', holds: [101, 106], feed: (i) => H.nseSource(env, i, { floor: 101, cap: 106 }) },
                    { name: 'BSE', holds: [102, 107], feed: (i) => H.bseSource(env, i, { floor: 102, cap: 107 }) }),
    { name: 'AD', holds: [103, 108], feed: (i) => H.docSource(env, i, { price_band_floor: 103, price_band_cap: 108 }, 'PRICE_BAND_AD') },
    { name: 'CG', holds: [104, 109], feed: (i) => H.cgSource(env, i, { floor: 104, cap: 109 }) }] },
  { field: 'lot size', seed: closed, sources: (t) => [
    ...exchanges(t, { name: 'NSE', holds: [lotOf(t, 0)], feed: (i) => H.nseSource(env, i, { lot: lotOf(t, 0) }) },
                    { name: 'BSE', holds: [lotOf(t, 1)], feed: (i) => H.bseSource(env, i, { lot: lotOf(t, 1) }) }),
    { name: 'AD', holds: [lotOf(t, 2)], feed: ad({ lot_size: lotOf(t, 2) }) }] },
  { field: 'open date', seed: closed, sources: (t) => [
    ...exchanges(t, { name: 'NSE', holds: [H.day(-14)], feed: (i) => H.nseSource(env, i, { open: H.day(-14) }) },
                    { name: 'BSE', holds: [H.day(-16)], feed: (i) => H.bseSource(env, i, { open: H.day(-16) }) }),
    { name: 'AD', holds: [H.day(-18)], feed: ad({ open_date: H.day(-18), close_date: H.day(-12) }) },
    { name: 'CG', holds: [H.day(-20)], feed: (i) => H.cgSource(env, i, { open: H.day(-20) }) }] },
  { field: 'issue size (exchange share count is a reading, not the issue size)', seed: closed, sources: (t) => [
    ...exchanges(t, { name: 'NSE', holds: [3100000], feed: (i) => H.nseSource(env, i, { shares: 3100000 }) },
                    { name: 'BSE', holds: [3200000], feed: (i) => H.bseSource(env, i, { shares: 3200000 }) }),
    { name: 'AD', holds: [333], feed: ad({ total_offer_amount_at_cap: 333 }) },
    { name: 'CG', holds: [340000000], feed: (i) => H.cgSource(env, i, { shares: 3400000 }) }] },
  { field: 'lead managers', seed: closed, sources: (t) => [
    ...(t === 'NSE' ? [] : [{ name: 'BSE' as const, holds: ['Tolvan Securities'], feed: (i: H.Ipo) => H.bseSource(env, i, { lm: ['Tolvan Securities Limited'] }) }]),
    { name: 'RHP', holds: ['Quillon Capital'], feed: rhp({ lead_managers: ['Quillon Capital Advisors Limited'] }) },
    { name: 'CG', holds: ['Brevik Finserv'], feed: (i) => H.cgSource(env, i, { lm: ['Brevik Finserv Limited'] }) }] },
  { field: 'P/E (printed)', seed: closed, sources: () => [
    { name: 'AD', holds: [21.5], feed: ad({ pe_at_cap: 21.5 }) },
    { name: 'RHP', holds: [22.5], feed: rhp({ pe_at_cap: 22.5 }) }] },
  { field: 'profit', seed: closed, sources: () => [
    { name: 'RHP', holds: [200], feed: rhp({ pat_by_fy: { '2026': 200 }, revenue_by_fy: { '2026': 2000 }, total_income_by_fy: { '2026': 2000 } }) },
    { name: 'CG', holds: [23.4], feed: (i) => H.cgProfit(env, i) }] },
  { field: 'promoter holding before', seed: closed, sources: () => [
    { name: 'DRHP', holds: [81.5], feed: (i) => H.docSource(env, i, { ...BAND, promoter_group_holding_pre_pct: 81.5, promoter_group_holding_post_pct: 58 }, 'DRHP') },
    { name: 'RHP', holds: [80.5], feed: rhp({ promoter_group_holding_pre_pct: 80.5, promoter_group_holding_post_pct: 58 }) }] },
  { field: 'refund date', seed: (t) => H.seedCg(env, t, { allotmentDate: H.CG_DATES.allotment }), sources: () => [
    { name: 'RHP', holds: ['2026-09-03'], feed: (i) => H.docSource(env, i, { refund_date: '2026-09-03', close_date: H.CG_DATES.close }, 'RHP') },
    { name: 'CG', holds: ['2026-09-02'], feed: (i) => H.cgStructure(env, i) }] },
  { field: 'retail reserved shares', seed: (t) => H.seedCg(env, t), sources: () => [
    { name: 'RHP', holds: [1800000], feed: rhp({ offer_shares_total: 5641600, rsv_qib: 2673600, rsv_nii: 1168000, rsv_retail: 1800000 }) },
    { name: 'CG', holds: [1878400], feed: (i) => H.cgRetail(env, i) }] },
];

const holds = (rows: Array<{ type: string; fields: string }>, s: Src) =>
  rows.some((r) => TYPE_OF[s.name].includes(r.type) && s.holds.every((v) => r.fields.includes(String(v))));

describe('a repeat read of one source (saveSourceRow)', () => {
  it('keeps a field the later read lacks, drops it only when withdrawn, and replaces on a new file', async () => {
    const ipo = await H.seedIpo(env, 'MB', 'OPEN');
    const stated = (value: unknown) => ({ status: 'STATED' as const, value });
    const save = (fields: Record<string, any>, fingerprint: string | null = null) => saveSourceRow(env.db as never,
      { ipoId: ipo.id, sourceType: 'NSE', link: 'https://example.com/a', dateUnknown: true, readAt: new Date().toISOString(), fingerprint, fields });
    const read = async () => JSON.parse((await H.sourceRows(env, ipo))[0].fields);
    await save({ lot_size: stated(130), open_date: stated('2027-01-02'), close_date: stated('2027-01-06') });
    await save({ lot_size: stated(140), open_date: { status: 'NOT_FOUND', value: null } });
    expect(await read()).toEqual({ lot_size: stated(140), open_date: stated('2027-01-02'), close_date: stated('2027-01-06') });
    await save({ close_date: { status: 'NOT_PRINTED', value: null } });
    expect((await read()).close_date).toEqual({ status: 'NOT_PRINTED', value: null });
    await save({ lot_size: stated(150) }, 'b'.repeat(64));
    expect(await read()).toEqual({ lot_size: stated(150) });
  });
});

for (const t of ['MB', 'NSE', 'BSE'] as H.Type[]) describe(t, () => {
  for (const c of CASES) {
    for (const reverse of [false, true]) {
      // Price band, Mainboard/NSE/BSE, listed order: the last (Chittorgarh) record has another band, so the
      // identity re-check holds it as a possible other IPO and no IPO id exists to file it under (OD-68, OD-85).
      const heldByIdentity = c.field === 'price band' && !reverse;
      (heldByIdentity ? it.fails : it)(`[L19 L94] ${c.field}: every source has its own saved answer (${reverse ? 'reverse' : 'listed'} arrival order)`, async () => {
        const ipo = await c.seed(t);
        const srcs = reverse ? [...c.sources(t)].reverse() : c.sources(t);
        for (const s of srcs) await s.feed(ipo);
        const rows = await H.sourceRows(env, ipo);
        const missing = srcs.filter((s) => !holds(rows, s)).map((s) => s.name);
        expect({ missingSources: missing }).toEqual({ missingSources: [] });
      });
    }
  }
  // Which source won (ipo_field_winners) belongs to the source-order work, not to this step.
  it.todo('[L94] the final record says which source won (ipo_field_winners), lot size');
  // L49 / L209: a like-for-like mismatch between the exchange reading and the document's size raises an alert
  // cannot be tested as written: the spec does not say what the like-for-like comparison is or where the alert lands.
  it.todo('[L49 L209] issue size: a real exchange mismatch raises an alert');
});
