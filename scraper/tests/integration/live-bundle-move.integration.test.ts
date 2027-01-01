// Requirement 6.2: ONE complete record (floor, cap, lot) from a better proven source moves all three on an
// UPCOMING or OPEN IPO, through the real save path. Everything else stays as it was.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import * as H from './live-save-harness';

let env: H.Env;
beforeAll(async () => { env = await H.load(); });
beforeEach(async () => { await env.db.execute(sql`truncate table ipos cascade`); await env.redis.flushall(); });

type Holder = 'NSE' | 'BSE' | 'DOC' | 'CG' | 'ADMIN';
const SRC: Record<Holder, string> = { NSE: 'NSE', BSE: 'BSE', DOC: 'DRHP', CG: 'CHITTORGARH', ADMIN: 'ADMIN' };
const FIELDS = ['priceRangeMin', 'priceRangeMax', 'lotSize'];
const own = (t: H.Type): 'NSE' | 'BSE' => (t === 'BSE' ? 'BSE' : 'NSE');
const oldLot = (t: H.Type) => (t === 'MB' ? 140 : 1200);
const newLot = (t: H.Type) => (t === 'MB' ? 130 : 1600);
const next = (t: H.Type) => ({ floor: 110, cap: 115, lot: newLot(t) });
const OLD = (t: H.Type, s: string) => `100-105x${oldLot(t)} [${s},${s},${s}]`;
const NEW = (t: H.Type, s: string) => `110-115x${newLot(t)} [${s},${s},${s}]`;

async function seed(t: H.Type, holder: Holder, phase: H.Phase = 'OPEN', extra: Record<string, unknown> = {}) {
  const ipo = await H.seedIpo(env, t, phase, {
    priceRangeMin: '100', priceRangeMax: '105', lotSize: oldLot(t), faceValue: 10,
    openDate: H.window(phase).open, closeDate: H.window(phase).close, ...extra,
  });
  await env.db.insert(env.schema.fieldSources).values(FIELDS.map((fieldName) => ({
    ipoId: ipo.id, tableName: 'ipos', fieldName, source: SRC[holder], dataLineage: holder === 'DOC' ? { docType: 'RHP' } : null,
  })) as never);
  return ipo;
}

const terms = async (ipo: H.Ipo) => {
  const s = await H.stored(env, ipo);
  const rows = (await env.db.execute(sql`select field_name, source from field_sources where ipo_id = ${ipo.id}`)).rows as any[];
  return `${s.band[0]}-${s.band[1]}x${s.lot} [${FIELDS.map((f) => rows.find((r) => r.field_name === f)?.source ?? '-').join(',')}]`;
};

/** The persister's own door, for record shapes a real scraper cannot build. */
async function door(source: string, ipo: H.Ipo, record: Record<string, unknown>) {
  const { upsertIPO } = await import('../../src/services/data-persister');
  const { IPORepository } = await import('@ipodhan/shared/repositories/ipo-repository');
  await upsertIPO(new IPORepository(env.db as never, env.redis as never), {
    companyName: ipo.name, symbol: ipo.symbol, offeringType: 'IPO', status: ipo.phase,
    listingExchange: ipo.type === 'MB' ? 'BOTH' : ipo.type, ...record,
  } as never, source as never);
}
const full = (t: H.Type) => ({ priceRangeMin: 110, priceRangeMax: 115, lotSize: newLot(t) });

for (const t of ['MB', 'NSE', 'BSE'] as H.Type[]) {
  for (const phase of ['UPCOMING', 'OPEN'] as const) {
    describe(`${t} ${phase}: gains`, () => {
      it.each(['DOC', 'CG'] as const)('the own exchange with its lot replaces %s, and it is listed', async (holder) => {
        const ipo = await seed(t, holder, phase);
        await (own(t) === 'BSE' ? H.bseSource : H.nseSource)(env, ipo, next(t));
        expect(await terms(ipo)).toBe(NEW(t, own(t)));
        const listed = (await env.db.execute(sql`select field_name from data_conflicts where ipo_id = ${ipo.id}
          and resolved_source = ${own(t)} and field_name in ('priceRangeMin','priceRangeMax','lotSize')`)).rows.map((r: any) => r.field_name);
        expect(listed.sort()).toEqual(['lotSize', 'priceRangeMax', 'priceRangeMin']);
      });

      it.each(['RHP', 'CG'] as const)('a price band advertisement replaces %s', async (holder) => {
        const ipo = await seed(t, holder === 'RHP' ? 'DOC' : 'CG', phase);
        await H.docSource(env, ipo, { price_band_floor: 110, price_band_cap: 115, lot_size: newLot(t) }, 'PRICE_BAND_AD');
        expect(await terms(ipo)).toBe(NEW(t, 'DRHP'));
      });

      it('the own exchange revises its own band and lot, proven', async () => {
        const ipo = await seed(t, own(t), phase);
        await (own(t) === 'BSE' ? H.bseSource : H.nseSource)(env, ipo, next(t));
        expect(await terms(ipo)).toBe(NEW(t, own(t)));
      });
    });
  }

  describe(`${t}: as before`, () => {
    it('a band with no board on the row stays (tester T1)', async () => {
      const ipo = await seed(t, 'CG', 'OPEN', { segment: null });
      await door('BSE', ipo, full(t));
      expect((await H.stored(env, ipo)).band).toEqual([100, 105]);
    });

    it('a reversed band with a new lot moves neither end (tester T2)', async () => {
      const ipo = await seed(t, 'DOC');
      await door('BSE', ipo, { priceRangeMin: 115, priceRangeMax: 110, lotSize: newLot(t) });
      expect((await H.stored(env, ipo)).band).toEqual([100, 105]);
    });

    it.each(['NCD', 'RIGHTS', 'FPO', 'TENDER', 'IPP'])('a %s record does not move the band', async (offeringType) => {
      const ipo = await seed(t, 'CG');
      await door('BSE', ipo, { ...full(t), offeringType });
      expect((await H.stored(env, ipo)).band).toEqual([100, 105]);
    });

    it('a lower source and an admin value stay', async () => {
      const lower = await seed(t, own(t));
      await H.docSource(env, lower, { price_band_floor: 110, price_band_cap: 115, lot_size: newLot(t) }, 'PRICE_BAND_AD');
      expect((await H.stored(env, lower)).band).toEqual([100, 105]);
      const admin = await seed(t, 'ADMIN');
      await door(own(t), admin, full(t));
      expect(await terms(admin)).toBe(OLD(t, 'ADMIN'));
    });

    // An admin hold set after consolidation decided: only the write transaction sees it.
    it.each(FIELDS)('a late admin hold on %s alone: none of the three is written', async (field) => {
      const ipo = await seed(t, 'CG');
      await env.db.execute(sql`insert into field_protection_metadata (ipo_id, table_name, field_name, is_protected)
        values (${ipo.id}::uuid, 'ipos', ${field}, true)`);
      await door(own(t), ipo, full(t));
      expect(await terms(ipo)).toBe(OLD(t, 'CHITTORGARH'));
    });

    // Same race on the orchestrator save path, which the real NSE and BSE scrapers use.
    it.each(FIELDS)('an admin save on %s mid-write through the exchange scraper: none of the three is written', async (field) => {
      const ipo = await seed(t, 'CG');
      const { IPORepository } = await import('@ipodhan/shared/repositories/ipo-repository');
      const write = IPORepository.prototype.updateReportingHolds;
      const spy = vi.spyOn(IPORepository.prototype, 'updateReportingHolds').mockImplementationOnce(async function (this: InstanceType<typeof IPORepository>, ...args) {
        await env.db.execute(sql`insert into field_protection_metadata (ipo_id, table_name, field_name, is_protected)
          values (${ipo.id}::uuid, 'ipos', ${field}, true)`);
        return write.apply(this, args);
      });
      await (own(t) === 'BSE' ? H.bseSource : H.nseSource)(env, ipo, next(t));
      spy.mockRestore();
      expect(await terms(ipo)).toBe(OLD(t, 'CHITTORGARH'));
    });
  });
}

// The write gate: its input check drops a field before consolidation, so the record is no longer complete and the
// path is not taken (the lot then moves alone, as before). The door this write uses is in no enforce group, so the
// gate drops nothing after the decision.
describe('with the write gate enforced, never one or two of the three', () => {
  beforeEach(() => { process.env.WRITE_GATE_ENFORCE_MAIN_MERGE = 'true'; process.env.WRITE_GATE_ENFORCE_NEW_FIELDS = 'true'; });
  afterEach(() => { delete process.env.WRITE_GATE_ENFORCE_MAIN_MERGE; delete process.env.WRITE_GATE_ENFORCE_NEW_FIELDS; });

  it('a complete record is written whole', async () => {
    const ipo = await seed('MB', 'CG');
    await H.nseSource(env, ipo, next('MB'));
    expect(await terms(ipo)).toBe(NEW('MB', 'NSE'));
  });

  it.each(['priceRangeMin', 'priceRangeMax', 'lotSize'])('a record the gate refuses on %s moves no band end', async (field) => {
    const ipo = await seed('MB', 'CG');
    await door('NSE', ipo, { ...full('MB'), [field]: -5 }).catch(() => undefined);
    expect((await H.stored(env, ipo)).band).toEqual([100, 105]);
  });
});
