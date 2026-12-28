// The open points of the one source order (row E-fix-source-order, D203): a price band moves as one unit, a failed
// answer is never saved as stated, a cleared date keeps no winner, a higher source's shorter list wins.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import * as H from './live-save-harness';

process.env.ENABLE_RANK_TABLE_ORDER = 'on';
process.env.ENABLE_SOURCE_ROWS = 'true';

const raw = vi.hoisted(() => ({ band: { floor: 200, cap: 150 } }));
vi.mock('../../src/services/field-plan-walk-nse-fetcher.js', async (original) => ({
  ...(await original<object>()),
  buildNseFetcher: () => async (_i: string, _t: string, _r: string, field: string) => ({
    outcome: 'SUPPLIED', value: field === 'price_range_min' ? raw.band.floor : raw.band.cap,
  }),
}));

let env: H.Env;
beforeAll(async () => { env = await H.load(); });

const hold = (ipo: H.Ipo, field: string) => env.db.execute(sql`
  insert into field_protection_metadata (ipo_id, table_name, field_name, is_protected) values (${ipo.id}::uuid, 'ipos', ${field}, true)`);
const conflicts = async (ipo: H.Ipo, field: string) =>
  (await env.db.execute(sql`select 1 from data_conflicts where ipo_id = ${ipo.id}::uuid and field_name = ${field}`)).rows.length;

describe('a price band is one unit', () => {
  for (const [name, revised] of [['a revised band', [101, 106]], ['a band above the held cap', [110, 115]]] as const) {
    it(`${name}: an admin-held cap keeps the whole stored band`, async () => {
      const ipo = await H.seedIpo(env, 'MB', 'UPCOMING', {}, { designatedExchange: 'NSE' });
      await H.nseSource(env, ipo, { floor: 100, cap: 105 });
      await hold(ipo, 'priceRangeMax');
      await H.nseSource(env, ipo, { floor: revised[0], cap: revised[1] });
      expect((await H.stored(env, ipo)).band).toEqual([100, 105]);
    });
  }

  it('a higher source holding the cap keeps the whole stored band and files the difference', async () => {
    const ipo = await H.seedIpo(env, 'MB', 'UPCOMING', { priceRangeMin: 100, priceRangeMax: 105 }, { designatedExchange: 'NSE' });
    const { FieldSourcesRepository } = await import('@ipodhan/shared');
    const repo = new FieldSourcesRepository(env.db, env.redis as never);
    await repo.trackFieldUpdate({ ipoId: ipo.id, tableName: 'ipos', fieldName: 'priceRangeMin', source: 'CHITTORGARH' as never });
    await repo.trackFieldUpdate({ ipoId: ipo.id, tableName: 'ipos', fieldName: 'priceRangeMax', source: 'NSE' as never });
    await H.bseSource(env, ipo, { floor: 101, cap: 106 });
    expect((await H.stored(env, ipo)).band).toEqual([100, 105]);
    expect(await conflicts(ipo, 'priceRangeMin')).toBeGreaterThan(0);
  });

  it('a write of one end that would put the floor above the cap is refused', async () => {
    const ipo = await H.seedIpo(env, 'MB', 'UPCOMING', { priceRangeMin: 100, priceRangeMax: 105 });
    const { IPORepository } = await import('@ipodhan/shared');
    const { dropped } = await new IPORepository(env.db, env.redis as never).updateReportingHolds(ipo.id, { priceRangeMin: 200 });
    expect(dropped).toContain('priceRangeMin');
    expect((await H.stored(env, ipo)).band).toEqual([100, 105]);
  });
});

describe('a one-end claim', () => {
  it('writes nothing to the band', async () => {
    const ipo = await H.seedIpo(env, 'MB', 'UPCOMING', { priceRangeMin: 100, priceRangeMax: 105 });
    const { IPORepository } = await import('@ipodhan/shared');
    const f = await import('../../src/services/consolidation-factory.js');
    const repo = new IPORepository(env.db, env.redis as never);
    const orchestrator = f.createConsolidationOrchestrator(repo, f.buildConsolidationDeps(env.db, env.redis), env.redis as never);
    const existing = await repo.findById(ipo.id);
    await orchestrator.consolidatedUpsertIPO(
      { id: ipo.id, companyName: ipo.name, symbol: ipo.symbol, segment: 'MAINBOARD', offeringType: 'IPO', priceRangeMax: 110 } as never,
      'NSE', 100, existing as never, ['priceRangeMax']);
    expect((await H.stored(env, ipo)).band).toEqual([100, 105]);
  });
});

describe('a walk answer is saved as stated only after its check', () => {
  it('a floor above its cap is saved as failed, with the value', async () => {
    const ipo = await H.seedIpo(env, 'MB', 'UPCOMING');
    const { buildFieldPlanWalkFetchers } = await import('../../src/services/field-plan-walk-deps.js');
    const answer = await buildFieldPlanWalkFetchers(env.redis as never).NSE(ipo.id, 'ipos', '', 'price_range_min', { ranks: {} as never });
    expect(answer.outcome).toBe('CHECK_FAILED');
    const rows = (await H.sourceRows(env, ipo)).filter((r) => r.type === 'NSE');
    expect(JSON.parse(rows[0].fields).price_range_min).toMatchObject({ status: 'FAILED', value: 200 });
  });
});

describe('a cleared date keeps no winner', () => {
  it('removes the recorded winner with the document date', async () => {
    const ipo = await H.seedIpo(env, 'MB', 'OPEN', {}, { initiationOfRefundsDate: H.day(8) });
    const { FieldSourcesRepository, removeDocumentSuppliedDates } = await import('@ipodhan/shared') as any;
    await new FieldSourcesRepository(env.db, env.redis as never).trackFieldUpdate({ ipoId: ipo.id, tableName: 'ipo_details', fieldName: 'initiationOfRefundsDate', source: 'DRHP' as never });
    await env.db.execute(sql`insert into ipo_field_winners (ipo_id, table_name, row_key, field_name, reason_code)
      values (${ipo.id}::uuid, 'ipo_details', '', 'initiationOfRefundsDate', 'RANK')`);
    await removeDocumentSuppliedDates(env.db, ipo.id, ['initiationOfRefundsDate'], ['DRHP']);
    const left = await env.db.execute(sql`select 1 from ipo_field_winners where ipo_id = ${ipo.id}::uuid`);
    expect(left.rows).toHaveLength(0);
  });
});

describe('a higher source replaces a longer list with its shorter complete one', () => {
  for (const type of ['MB', 'NSE', 'BSE'] as H.Type[]) {
    it(`${type}: the RHP's two lead managers replace Chittorgarh's three`, async () => {
      const ipo = await H.seedIpo(env, type, 'UPCOMING', { leadManagers: ['Alpha Capital Limited', 'Beta Securities Limited', 'Gamma Advisors Limited'] });
      const { FieldSourcesRepository } = await import('@ipodhan/shared');
      await new FieldSourcesRepository(env.db, env.redis as never).trackFieldUpdate({ ipoId: ipo.id, tableName: 'ipos', fieldName: 'leadManagers', source: 'CHITTORGARH' as never });
      const report = await H.docSource(env, ipo, { price_band_floor: 100, price_band_cap: 105, lead_managers: ['Alpha Capital Limited', 'Beta Securities Limited'] }, 'RHP');
      expect((await H.stored(env, ipo)).lm, H.held([report])).toEqual(['Alpha Capital Limited', 'Beta Securities Limited']);
    });
  }
});
