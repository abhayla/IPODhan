// Requirement 6.2 (D202): the price band and lot of an upcoming or open IPO come from the best source that
// has read: its own exchange, then the other exchange, then an offer document, then Chittorgarh. Every pair
// through the real write path of each source. The case table is on row E-fix-live-hold-dates; the expected
// value is written from that order, not from the code.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import * as H from './live-save-harness';

let env: H.Env;
beforeAll(async () => { env = await H.load(); });
beforeEach(async () => { await env.db.execute(sql`truncate table ipos cascade`); });

type Terms = { floor: number; cap: number; lot: number };
type Source = 'NSE' | 'BSE' | 'DOC' | 'CG';
const ORDER: Record<H.Type, Source[]> = { MB: ['NSE', 'BSE', 'DOC', 'CG'], NSE: ['NSE', 'DOC', 'CG'], BSE: ['BSE', 'DOC', 'CG'] };
const PROVENANCE: Record<Source, string> = { NSE: 'NSE', BSE: 'BSE', DOC: 'DRHP', CG: 'CHITTORGARH' };

const oldTerms = (t: H.Type): Terms => ({ floor: 100, cap: 105, lot: t === 'MB' ? 140 : 1200 });
// Each lot keeps the application money inside the field rules.
const newTerms = (t: H.Type, sign: 1 | -1): Terms => ({ floor: 100 + sign * 10, cap: 105 + sign * 10, lot: t === 'MB' ? (sign > 0 ? 130 : 150) : sign > 0 ? 1600 : 1400 });
const text = (t: Terms) => `${t.floor}-${t.cap}x${t.lot}`;

async function seed(type: H.Type, phase: H.Phase, holder: Source | 'ADMIN' | null, was: Terms, extra: Record<string, unknown> = {}) {
  const ipo = await H.seedIpo(env, type, phase, {
    ...(holder ? { priceRangeMin: String(was.floor), priceRangeMax: String(was.cap), lotSize: was.lot } : {}),
    openDate: H.window(phase).open, closeDate: H.window(phase).close, faceValue: 10, ...extra,
  });
  if (holder) {
    await env.db.insert(env.schema.fieldSources).values(['priceRangeMin', 'priceRangeMax', 'lotSize'].map((fieldName) => ({
      ipoId: ipo.id, tableName: 'ipos', fieldName, source: holder === 'ADMIN' ? 'ADMIN' : PROVENANCE[holder],
      dataLineage: holder === 'DOC' ? { docType: 'RHP' } : null,
    })) as never);
  }
  return ipo;
}

async function says(source: Source, ipo: H.Ipo, t: Partial<Terms>, docType: 'RHP' | 'PRICE_BAND_AD' = 'PRICE_BAND_AD') {
  if (source === 'NSE') return H.nseSource(env, ipo, t);
  if (source === 'BSE') return H.bseSource(env, ipo, t);
  if (source === 'CG') {
    // The list record states no lot; the lot the page states is read by the structure fill, not this record.
    return H.cgSource(env, ipo, t);
  }
  return H.docSource(env, ipo, {
    ...(t.floor === undefined ? {} : { price_band_floor: t.floor }),
    ...(t.cap === undefined ? {} : { price_band_cap: t.cap }),
    ...(t.lot === undefined ? {} : { lot_size: t.lot }),
  }, docType);
}

/** The field-plan walk's write door: one field per call. 'DRHP' is what the walk passes for any offer document. */
async function walkWrites(source: 'NSE' | 'BSE' | 'DRHP', ipo: H.Ipo, end: { floor?: number; cap?: number }) {
  const Ctor = (source === 'BSE' ? env.bseO.BSEScraperOrchestratorV2 : env.nseO.NSEScraperOrchestratorV2) as unknown as new () => any;
  const [row] = (await env.db.select().from(env.schema.ipos)).filter((r) => r.id === ipo.id);
  const field = end.floor === undefined ? 'priceRangeMax' : 'priceRangeMin';
  const orchestrator = new Ctor();
  orchestrator.initializeServices(); // what run() does before it writes
  const r = await orchestrator.consolidationOrchestrator.consolidatedUpsertIPO(
    { id: ipo.id, companyName: row.companyName, symbol: row.symbol, offeringType: row.offeringType, segment: row.segment, [field]: end.floor ?? end.cap },
    source, 100, row, [field]
  );
  expect(r?.skipped, r?.skipReason).toBeFalsy();
}

const stored = async (ipo: H.Ipo) => {
  const s = await H.stored(env, ipo);
  return `${s.band[0]}-${s.band[1]}x${s.lot}`;
};
const listed = async (ipo: H.Ipo) => (await env.db.execute(sql`
  SELECT field_name, resolution_reason AS reason, resolved_source AS winner FROM data_conflicts
  WHERE ipo_id = ${ipo.id} AND resolved_at IS NULL AND resolved_source IS NOT NULL AND field_name IN ('priceRangeMin','priceRangeMax','lotSize') ORDER BY field_name`)).rows as any[];

const FIELDS = ['lotSize', 'priceRangeMax', 'priceRangeMin'];

for (const type of ['MB', 'NSE', 'BSE'] as H.Type[]) {
  describe(type, () => {
    const pairs = ORDER[type].flatMap((first) => ORDER[type].filter((s) => s !== first).map((second) => ({ first, second })));
    for (const phase of ['UPCOMING', 'OPEN'] as const) {
      it.each(pairs)(`${phase}: $first holds, $second says higher or lower`, async ({ first, second }) => {
        const better = ORDER[type].indexOf(second) < ORDER[type].indexOf(first);
        for (const sign of [1, -1] as const) {
          await env.db.execute(sql`truncate table ipos cascade`);
          const ipo = await seed(type, phase, first, oldTerms(type));
          const offered = newTerms(type, sign);
          // A Chittorgarh list record carries no lot, so it can only offer a band.
          const want = better ? { ...offered, lot: second === 'CG' ? oldTerms(type).lot : offered.lot } : oldTerms(type);
          await says(second, ipo, offered);
          await says(second, ipo, offered);
          expect(await stored(ipo)).toBe(text(want));
          // A Chittorgarh record with another band has no exchange number or symbol to bind by: the whole
          // record is held for review at identity (OD-68), so no field row is written.
          if (second === 'CG') continue;
          const rows = await listed(ipo);
          expect(rows.map((r) => r.field_name)).toEqual(FIELDS);
          expect(new Set(rows.map((r) => r.winner))).toEqual(new Set([PROVENANCE[better ? second : first]]));
        }
      });
    }

    const own = ORDER[type][0] as 'NSE' | 'BSE';
    it(`${own} revises its own band and lot, proven by symbol and name: replaced and listed`, async () => {
      const ipo = await seed(type, 'OPEN', own, oldTerms(type));
      await says(own, ipo, newTerms(type, 1));
      expect(await stored(ipo)).toBe(text(newTerms(type, 1)));
      expect((await listed(ipo)).map((r) => `${r.field_name}:${r.winner}`)).toEqual(FIELDS.map((f) => `${f}:${own}`));
    });

    it(`${own} with no symbol to prove it: the whole record is held for review (OD-68) and nothing moves`, async () => {
      const ipo = await seed(type, 'OPEN', own, oldTerms(type), { symbol: null });
      await says(own, ipo, newTerms(type, 1));
      expect(await stored(ipo)).toBe(text(oldTerms(type)));
    });

    it.each(['CG', 'DOC'] as const)('a reversed band from the exchange does not replace the %s band', async (holder) => {
      const ipo = await seed(type, 'OPEN', holder, oldTerms(type));
      await says(own, ipo, { floor: 120, cap: 110 });
      expect((await H.stored(env, ipo)).band).toEqual([100, 105]);
    });

    // The field-plan walk offers one end per write, so a lone end must never pair with the stored other end.
    it.each([
      { holder: 'CG', writer: own, ends: [{ floor: 90 }, { floor: 103 }, { cap: 115 }, { cap: 102 }] },
      { holder: 'CG', writer: 'DOC', ends: [{ floor: 90 }, { floor: 103 }, { cap: 115 }, { cap: 102 }] },
      { holder: 'DOC', writer: own, ends: [{ floor: 90 }, { cap: 115 }] },
    ] as const)('one end alone from $writer never moves a $holder band', async ({ holder, writer, ends }) => {
      for (const end of ends) {
        await env.db.execute(sql`truncate table ipos cascade`);
        const ipo = await seed(type, 'OPEN', holder, oldTerms(type));
        for (let i = 0; i < 2; i++) await (writer === 'DOC' ? says(writer, ipo, end) : walkWrites(writer, ipo, end));
        expect((await H.stored(env, ipo)).band, JSON.stringify(end)).toEqual([100, 105]);
      }
    });

    it('an admin value stays', async () => {
      const ipo = await seed(type, 'OPEN', 'ADMIN', oldTerms(type));
      await says(own, ipo, newTerms(type, 1));
      expect(await stored(ipo)).toBe(text(oldTerms(type)));
    });

    it('Chittorgarh changing its own band is held', async () => {
      const ipo = await seed(type, 'OPEN', 'CG', oldTerms(type));
      await says('CG', ipo, newTerms(type, 1));
      expect(await stored(ipo)).toBe(text(oldTerms(type)));
    });

    it('a price band advertisement replaces the band and lot an RHP gave (D19)', async () => {
      const ipo = await seed(type, 'UPCOMING', 'DOC', oldTerms(type));
      await says('DOC', ipo, newTerms(type, 1), 'PRICE_BAND_AD');
      expect(await stored(ipo)).toBe(text(newTerms(type, 1)));
    });
  });
}

describe('mainboard, one exchange over the other', () => {
  // The floor agrees, so the record binds by name alone; that is no proof it is this IPO.
  it('the better exchange bound by name alone cannot replace the other exchange: held and flagged', async () => {
    const ipo = await seed('MB', 'OPEN', 'BSE', oldTerms('MB'), { symbol: null });
    await says('NSE', ipo, { floor: 100, cap: 115, lot: 130 });
    expect(await stored(ipo)).toBe(text(oldTerms('MB')));
    expect((await listed(ipo)).map((r) => `${r.field_name}:${r.reason}`)).toEqual(['lotSize:HELD_UNPROVEN_SAME_IPO', 'priceRangeMax:HELD_UNPROVEN_SAME_IPO']);
  });

  it('an exchange cannot revise its own cap and lot when bound by name alone: held and flagged', async () => {
    const ipo = await seed('MB', 'OPEN', 'NSE', oldTerms('MB'), { symbol: null });
    await says('NSE', ipo, { floor: 100, cap: 115, lot: 130 });
    expect(await stored(ipo)).toBe(text(oldTerms('MB')));
    expect((await listed(ipo)).map((r) => r.field_name)).toEqual(['lotSize', 'priceRangeMax']);
  });

  // The band is a pair: the floor agrees, so only the cap is offered as a change, by a source below the holder.
  it('one end held by a better source keeps the other end too', async () => {
    const ipo = await seed('MB', 'OPEN', 'CG', oldTerms('MB'));
    await env.db.execute(sql`UPDATE field_sources SET source = 'NSE' WHERE ipo_id = ${ipo.id} AND field_name = 'priceRangeMax'`);
    await says('DOC', ipo, { floor: 90, cap: 95 });
    expect((await H.stored(env, ipo)).band).toEqual([100, 105]);
  });

  it('BSE is the IPO\'s own exchange when the RHP designates it (D27): BSE replaces NSE', async () => {
    const ipo = await H.seedIpo(env, 'MB', 'OPEN', { priceRangeMin: '100', priceRangeMax: '105', lotSize: 140, openDate: H.window('OPEN').open, closeDate: H.window('OPEN').close }, { designatedExchange: 'BSE' });
    await env.db.insert(env.schema.fieldSources).values(['priceRangeMin', 'priceRangeMax', 'lotSize'].map((fieldName) => ({ ipoId: ipo.id, tableName: 'ipos', fieldName, source: 'NSE' })) as never);
    await says('BSE', ipo, newTerms('MB', 1));
    expect(await stored(ipo)).toBe(text(newTerms('MB', 1)));
  });
});

// Case C: a band the field rules refuse (over 20% wide on mainboard, 40% on SME) moves neither end and no lot,
// whichever writer states it. A BSE record carries no segment, so only the stored row can judge it.
const IMPOSSIBLE = [[231, 343], [231, 2430], [23, 243], [231, 24300]] as const;

describe('an impossible band is stored by no writer', () => {
  for (const type of ['MB', 'NSE', 'BSE'] as H.Type[]) {
    const own = ORDER[type][0] as 'NSE' | 'BSE';
    const writers = ORDER[type].filter((s) => s !== 'CG');
    for (const phase of ['UPCOMING', 'OPEN'] as const) {
      it.each((['DOC', own, 'CG'] as const).flatMap((holder) => writers.map((writer) => ({ holder, writer }))))(
        `${type} ${phase}: $holder holds, $writer says an impossible band`,
        async ({ holder, writer }) => {
          for (const [floor, cap] of IMPOSSIBLE) {
            await env.db.execute(sql`truncate table ipos cascade`);
            const ipo = await seed(type, phase, holder, oldTerms(type));
            await says(writer, ipo, { floor, cap, lot: type === 'MB' ? 61 : 560 });
            expect(await stored(ipo), `${floor}-${cap}`).toBe(text(oldTerms(type)));
          }
        }
      );
    }
  }

  it('the refusal is listed for the admin with the rule that refused it', async () => {
    const ipo = await seed('BSE', 'OPEN', 'DOC', oldTerms('BSE'));
    await says('BSE', ipo, { floor: 231, cap: 24300, lot: 560 });
    const rows = await listed(ipo);
    expect(rows.map((r) => `${r.field_name}:${r.reason}`)).toEqual(
      FIELDS.map((f) => `${f}:MERGED_RECORD_VALIDATION:PRICE_BAND_TOO_WIDE_SME`)
    );
  });

  // Storable exactly at the SEBI limit.
  it.each([
    { type: 'MB', floor: 100, cap: 120, lot: 120 },
    { type: 'BSE', floor: 100, cap: 140, lot: 1000 },
  ] as const)('$type $floor-$cap from the exchange is still stored', async ({ type, floor, cap, lot }) => {
    const ipo = await seed(type, 'OPEN', 'DOC', oldTerms(type));
    await says(ORDER[type][0], ipo, { floor, cap, lot });
    expect(await stored(ipo)).toBe(text({ floor, cap, lot }));
  });

  // A fixed price is one number, not a band of zero width.
  it('a fixed price from the exchange fills a blank band', async () => {
    const ipo = await seed('BSE', 'OPEN', null, oldTerms('BSE'));
    await says('BSE', ipo, { floor: 110, cap: 110, lot: 1200 });
    expect(await stored(ipo)).toBe(text({ floor: 110, cap: 110, lot: 1200 }));
  });
});

// F2: a record of another offering that bound to the IPO row states nothing about the IPO's terms.
describe('only an IPO record replaces a held band or lot', () => {
  for (const type of ['MB', 'NSE'] as const) {
    it.each(['NCD', 'IPP', 'FPO'])(`${type}: a %s record does not move a Chittorgarh band or lot`, async (offeringType) => {
      const ipo = await seed(type, 'OPEN', 'CG', oldTerms(type));
      await H.nseSource(env, ipo, newTerms(type, 1), offeringType);
      expect(await stored(ipo)).toBe(text(oldTerms(type)));
    });
  }
});

// The walk brings a new band one end at a time, so the first end meets the other end still stored. That half
// pair is never judged: only a record stating both ends is (reviews/20261231-R-PR2547-3).
describe('a one-end write is not judged against the other stored end', () => {
  it.each([
    { phase: 'CLOSED', holder: 'CG', floor: 100, cap: 105 },
    { phase: 'CLOSED', holder: 'NSE', floor: 100, cap: 105 },
    { phase: 'CLOSED', holder: null, floor: 100, cap: 105 },
    { phase: 'OPEN', holder: null, floor: 100, cap: 105 },
    { phase: 'CLOSED', holder: 'CG', floor: 105, cap: 105 },
    { phase: 'OPEN', holder: null, floor: 105, cap: 105 },
  ] as const)('$phase mainboard, $holder holds $floor-$cap, a document writes 211 then 222', async ({ phase, holder, floor, cap }) => {
    const ipo = await seed('MB', phase, holder, oldTerms('MB'), { priceRangeMin: String(floor), priceRangeMax: String(cap) });
    await walkWrites('DRHP', ipo, { floor: 211 });
    await walkWrites('DRHP', ipo, { cap: 222 });
    expect((await H.stored(env, ipo)).band).toEqual([211, 222]);
  });

  // The persister's own door (`upsertIPO`) drags the lot out with a NEW refused band, not with a repeat or one end.
  it.each([
    { what: 'repeating a stored too-wide band', record: { priceRangeMin: 100, priceRangeMax: 150 }, lot: 98 },
    { what: 'stating one too-wide end', record: { priceRangeMax: 150 }, lot: 98 },
    { what: 'stating a new too-wide band', record: { priceRangeMin: 100, priceRangeMax: 160 }, lot: 140 },
  ])('a record $what leaves lot $lot', async ({ record, lot }) => {
    const { upsertIPO } = await import('../../src/services/data-persister');
    const { IPORepository } = await import('@ipodhan/shared/repositories/ipo-repository');
    const ipo = await seed('MB', 'OPEN', 'BSE', { floor: 100, cap: 150, lot: 140 });
    await upsertIPO(new IPORepository(env.db as never, env.redis as never), {
      companyName: ipo.name, symbol: ipo.symbol, offeringType: 'IPO', status: 'OPEN', listingExchange: 'BOTH', lotSize: 98, ...record,
    } as never, 'BSE');
    expect((await H.stored(env, ipo)).lot).toBe(lot);
  });
});
