import { describe, it, expect, vi } from 'vitest';
import { planIdentityTwins, type TwinRow } from '../../../src/services/identity-twin-plan.js';
import { applyTwinPairs } from '../../../src/services/identity-twin-apply.js';

const CIN = 'U85110DL2017PLC322623';
/** child counts default to 0 for every row, as a successful read would give */
const plan = (rows: TwinRow[], cv?: Map<string, number> | null) =>
  planIdentityTwins(rows, cv === undefined ? new Map(rows.map((r) => [r.id, 0])) : cv);
function row(o: Partial<TwinRow> & { id: string }): TwinRow {
  return {
    slug: o.id,
    cin: CIN,
    isin: null,
    status: 'LISTED',
    segment: 'MAINBOARD',
    offeringType: 'IPO',
    openDate: '2026-09-01',
    issueSize: '1000',
    writeBlocked: false,
    createdAt: new Date('2026-08-20T00:00:00Z'),
    ...o,
  };
}

describe('planIdentityTwins', () => {
  it('merges a CIN twin with a different name when open date and size agree', () => {
    const p = plan([
      row({ id: 'a', lotSize: 1, createdAt: new Date('2026-08-20T00:00:00Z') }),
      row({ id: 'b', createdAt: new Date('2026-09-01T00:00:00Z'), issueSize: '1005' }),
    ]);
    expect(p.pairs).toHaveLength(1);
    expect(p.pairs[0]).toMatchObject({ keepId: 'a', dropId: 'b', verdict: 'MERGE' });
  });

  it('HOLDs, never merges, two rows whose CINs are two spellings of one company (E1680b)', () => {
    const p = plan([row({ id: 'a', lotSize: 1 }), row({ id: 'b', cin: 'L24100DL2017PLC322623' })]);
    expect(p.pairs).toHaveLength(1);
    expect(p.pairs[0]).toMatchObject({ verdict: 'HOLD' });
    expect(p.pairs[0].reason).toContain('two CIN spellings');
  });

  it('HOLDs a pair whose issue sizes are more than 1% apart (Rays-shaped 1.25bn vs 749.9m)', () => {
    const p = plan([
      row({ id: 'rays', issueSize: '749936590.00' }),
      row({ id: 'rays-o', issueSize: '1250000000.00' }),
    ]);
    expect(p.pairs[0].verdict).toBe('HOLD');
    expect(p.pairs[0].reason).toContain('never overrides');
  });

  it('keeps a WITHDRAWN draft and its refiling apart (another attempt)', () => {
    const p = plan([row({ id: 'live', openDate: null }), row({ id: 'old', status: 'WITHDRAWN', openDate: null })]);
    expect(p.pairs[0].verdict).toBe('NOT_TWINS');
  });

  it.each([
    ['hidden or locked', { writeBlocked: true }],
    ['POSTPONED', { status: 'POSTPONED' }],
  ])('a %s row is NOT_TWINS', (_n, o) => {
    const p = plan([row({ id: 'a' }), row({ id: 'b', ...(o as Partial<TwinRow>) })]);
    expect(p.pairs[0].verdict).toBe('NOT_TWINS');
  });

  it('HOLDs when one or both open dates are blank', () => {
    expect(plan([row({ id: 'a' }), row({ id: 'b', openDate: null })]).pairs[0].verdict).toBe('HOLD');
    expect(plan([row({ id: 'a', openDate: null }), row({ id: 'b', openDate: null })]).pairs[0].verdict).toBe('HOLD');
  });

  it('does not merge a segment or open-date difference', () => {
    expect(plan([row({ id: 'a' }), row({ id: 'b', segment: 'SME' })]).pairs[0].verdict).toBe('NOT_TWINS');
    expect(plan([row({ id: 'a' }), row({ id: 'b', openDate: '2026-09-02' })]).pairs[0].verdict).toBe('NOT_TWINS');
  });

  it('never groups on a shared symbol or name alone (no CIN or ISIN)', () => {
    const p = plan([row({ id: 'a', cin: null }), row({ id: 'b', cin: null })]);
    expect(p.pairs).toHaveLength(0);
  });

  it('a 3-row group has one survivor and names no row twice', () => {
    const p = plan([
      row({ id: 'a', lotSize: 1, priceRangeMax: 5 }),
      row({ id: 'b' }),
      row({ id: 'c' }),
    ]);
    expect(p.pairs.map((x) => x.keepId)).toEqual(['a', 'a']);
    expect(new Set(p.pairs.map((x) => x.dropId)).size).toBe(2);
  });

  it('a row in a CIN group and an ISIN group lands in one group', () => {
    const p = plan([
      row({ id: 'a', lotSize: 1, isin: 'INE000000001' }),
      row({ id: 'b', isin: null }),
      row({ id: 'c', cin: null, isin: 'INE000000001' }),
    ]);
    expect(p.pairs).toHaveLength(2);
    expect(new Set(p.pairs.map((x) => x.keepId))).toEqual(new Set(['a']));
  });

  it('digest covers verdict and survivor', () => {
    const a = plan([row({ id: 'a', lotSize: 1 }), row({ id: 'b' })]).digest;
    const b = plan([row({ id: 'a', lotSize: 1 }), row({ id: 'b', issueSize: '9999' })]).digest;
    expect(a).not.toEqual(b);
  });
});

describe('applyTwinPairs', () => {
  const merge = (id: string) =>
    plan([row({ id: 'k' + id, lotSize: 1 }), row({ id: 'd' + id })]).pairs;

  it('dry-runs then applies, never passes setIssueSize, notifies once per applied merge', async () => {
    const calls: Record<string, unknown>[] = [];
    const notify = vi.fn();
    const out = await applyTwinPairs(merge('1'), {
      repo: { mergeDuplicateInto: async (_k, _d, o) => (calls.push(o), { toDelete: [] }) },
      notify,
      mergedBy: 'duplicate-sweep',
      allowProd: true,
    });
    expect(out[0].result).toBe('MERGED');
    expect(calls).toHaveLength(2);
    expect(calls[0].apply).toBe(false);
    expect(calls[1]).toMatchObject({ apply: true, allowProd: true, mergedBy: 'duplicate-sweep' });
    expect(calls.every((c) => !('setIssueSize' in c))).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('a refused dry run is REFUSED, not applied, and notified; a throw does not stop the run', async () => {
    const notify = vi.fn();
    const pairs = [...merge('1'), ...merge('2')];
    let n = 0;
    const out = await applyTwinPairs(pairs, {
      repo: {
        mergeDuplicateInto: async (_k, _d, o) => {
          if (o.apply === false && n++ === 0) throw new Error('refused: close dates differ');
          return { toDelete: [] };
        },
      },
      notify,
      mergedBy: 'duplicate-sweep',
      allowProd: true,
    });
    expect(out.map((o) => o.result)).toEqual(['REFUSED', 'MERGED']);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('skips HOLD and NOT_TWINS pairs and never calls the repository', async () => {
    const repo = { mergeDuplicateInto: vi.fn() };
    const pairs = plan([row({ id: 'a', issueSize: '100' }), row({ id: 'b', issueSize: '900' })]).pairs;
    const out = await applyTwinPairs(pairs, { repo, notify: vi.fn(), mergedBy: 'x', allowProd: true });
    expect(out[0].result).toBe('SKIPPED_VERDICT');
    expect(repo.mergeDuplicateInto).not.toHaveBeenCalled();
  });
});

import { planCarryFields, checkMergeEligibility } from '@ipodhan/shared/utils/duplicate-ipo-merge';

describe('E-A36g review findings', () => {
  it('a carried column with no source on the dropped row is skipped for the sweep, never stamped ADMIN', () => {
    const inputs = [
      { column: 'registrar', keepValue: null, dropValue: 'Link Intime', dropProvenance: undefined },
      { column: 'lot_size', keepValue: null, dropValue: 50, dropProvenance: { source: 'NSE', confidence: 90 } as never },
    ];
    const sweep = planCarryFields(inputs, 'drop-id', { skipUnsourced: true });
    expect(sweep.map((p) => p.column)).toEqual(['lot_size']);
    expect(sweep.every((p) => p.source !== 'ADMIN')).toBe(true);
    // the attended tools keep their old behaviour
    expect(planCarryFields(inputs, 'drop-id').find((p) => p.column === 'registrar')?.source).toBe('ADMIN');
  });

  it('the sweep asks mergeDuplicateInto to skip unsourced carries, on the dry run and the apply', async () => {
    const calls: Record<string, unknown>[] = [];
    const pairs = plan([row({ id: 'k', lotSize: 1 }), row({ id: 'd' })]).pairs;
    await applyTwinPairs(pairs, {
      repo: { mergeDuplicateInto: async (_k, _d, o) => (calls.push(o), { toDelete: [] }) },
      notify: vi.fn(),
      mergedBy: 'duplicate-sweep',
      allowProd: true,
    });
    expect(calls.map((c) => c.skipUnsourcedCarry)).toEqual([true, true]);
  });

  it('the plan verdict for a blank open date matches checkMergeEligibility (HOLD vs refusal)', () => {
    const verdictPair = plan([row({ id: 'a' }), row({ id: 'b', openDate: null })]).pairs[0];
    const elig = checkMergeEligibility({
      keepOpenDate: '2026-09-01',
      dropOpenDate: null,
      keepOfferingType: 'IPO',
      dropOfferingType: 'IPO',
      keepCompanyName: 'Same Ltd',
      dropCompanyName: 'Same Ltd',
      forceDifferentName: true,
      identifiers: [],
      keepIssueSize: '1000',
      dropIssueSize: '1000',
    } as never);
    expect(verdictPair.verdict).toBe('HOLD');
    expect(elig.eligible).toBe(false);
  });

  it('a throw in one pair is reported by slug and the run continues', async () => {
    const pairs = [
      ...plan([row({ id: 'k1', lotSize: 1 }), row({ id: 'd1' })]).pairs,
      ...plan([row({ id: 'k2', lotSize: 1 }), row({ id: 'd2' })]).pairs,
    ];
    const out = await applyTwinPairs(pairs, {
      repo: {
        mergeDuplicateInto: async (k, d, o) => {
          if ((k === 'd1' || d === 'd1') && o.apply === true) throw new Error('boom');
          return { toDelete: [] };
        },
      },
      notify: vi.fn(),
      mergedBy: 'duplicate-sweep',
      allowProd: true,
    });
    expect(out.map((o) => o.result)).toEqual(['FAILED', 'MERGED']);
    expect(out[0].detail).toBe('boom');
  });
});

describe('OD-209 child data and key shape', () => {
  const pair = () => [row({ id: 'a', lotSize: 1 }), row({ id: 'b' })];
  it('HOLDs when the dropped row has subscriptions (never takes data off the page)', () => {
    const p = plan(pair(), new Map([['a', 0], ['b', 3]]));
    expect(p.pairs[0]).toMatchObject({ dropId: 'b', verdict: 'HOLD' });
    expect(p.pairs[0].reason).toMatch(/child row/);
  });
  it('HOLDs every pair when the child count could not be read, or a row is missing from it', () => {
    expect(plan(pair(), null).pairs[0].verdict).toBe('HOLD');
    expect(plan(pair(), new Map([['a', 0]])).pairs[0].verdict).toBe('HOLD');
  });
  it('merges when the dropped row has none, even if the survivor has some', () => {
    expect(plan(pair(), new Map([['a', 5], ['b', 0]])).pairs[0].verdict).toBe('MERGE');
  });
  it('OD-266: with both close dates equal, child data moves to the survivor instead of holding', () => {
    const rows = [row({ id: 'a', lotSize: 1, closeDate: '2026-09-03' }), row({ id: 'b', closeDate: '2026-09-03' })];
    const p = plan(rows, new Map([['a', 2], ['b', 3]]));
    expect(p.pairs[0]).toMatchObject({ dropId: 'b', verdict: 'MERGE', moveChildRows: true });
  });
  it('OD-266: a close date that differs or is blank keeps the HOLD and never asks for a move', () => {
    for (const close of ['2026-09-05', null]) {
      const rows = [row({ id: 'a', lotSize: 1, closeDate: '2026-09-03' }), row({ id: 'b', closeDate: close })];
      const pair = plan(rows, new Map([['a', 0], ['b', 3]])).pairs[0];
      expect(pair.verdict).toBe('HOLD');
      expect(pair.moveChildRows).toBeUndefined();
    }
  });
  it('a placeholder CIN or ISIN never groups rows', () => {
    const rows = [row({ id: 'a', cin: 'NA' }), row({ id: 'b', cin: 'NA' }), row({ id: 'c', cin: null, isin: 'n/a' }), row({ id: 'd', cin: null, isin: 'n/a' })];
    expect(plan(rows).pairs).toHaveLength(0);
  });
  it('Rays shape: both rows stay, the pair is a named HOLD, nothing is applied', async () => {
    const rays = plan([row({ id: 'rays', issueSize: '749936590.00' }), row({ id: 'rays-o', issueSize: '1250000000.00' })]);
    const repo = { mergeDuplicateInto: vi.fn() };
    const notify = vi.fn();
    const out = await applyTwinPairs(rays.pairs, { repo, notify, mergedBy: 'x', allowProd: true });
    expect(out[0].result).toBe('SKIPPED_VERDICT');
    expect(repo.mergeDuplicateInto).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
  });
  it('a refused or failed merge notifies the owner', async () => {
    const notify = vi.fn();
    await applyTwinPairs(pair().length ? plan(pair()).pairs : [], {
      repo: { mergeDuplicateInto: async () => { throw new Error('refused: x'); } },
      notify, mergedBy: 'x', allowProd: true,
    });
    expect(notify).toHaveBeenCalledWith(expect.stringMatching(/refused/), expect.any(String));
  });
});

describe('OD-209 survivor tie and reader-facing deletes', () => {
  it('a survivor tie (equal completeness and equal child data) is a HOLD, never a merge', () => {
    const p = plan([row({ id: 'a' }), row({ id: 'b' })]);
    expect(p.pairs[0].verdict).toBe('HOLD');
    expect(p.pairs[0].reason).toMatch(/no clear survivor/);
  });
  it('a survivor that is strictly more complete is not a tie', () => {
    expect(plan([row({ id: 'a', lotSize: 1 }), row({ id: 'b' })]).pairs[0].verdict).toBe('MERGE');
  });
  const mergePair = () => plan([row({ id: 'k', lotSize: 1 }), row({ id: 'd' })]).pairs;
  it('HELD_CHILD_DATA when the dry run lists a reader-facing table, apply never called', async () => {
    const calls: Record<string, unknown>[] = [];
    const notify = vi.fn();
    const out = await applyTwinPairs(mergePair(), {
      repo: { mergeDuplicateInto: async (_k, _d, o) => (calls.push(o), { toDelete: [{ table: 'listing_performance', col: 'ipo_id', count: 1 }, { table: 'field_sources', col: 'ipo_id', count: 40 }] }) },
      notify, mergedBy: 'x', allowProd: true,
    });
    expect(out[0].result).toBe('HELD_CHILD_DATA');
    expect(out[0].detail).toMatch(/listing_performance x1/);
    expect(out[0].detail).not.toMatch(/field_sources/);
    expect(calls).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });
  it('ipo_details and ipo_demand_graph rows on the dropped row hold the pair (the merge carries only ipos columns)', async () => {
    for (const table of ['ipo_details', 'ipo_demand_graph']) {
      const calls: Record<string, unknown>[] = [];
      const out = await applyTwinPairs(mergePair(), {
        repo: { mergeDuplicateInto: async (_k, _d, o) => (calls.push(o), { toDelete: [{ table, col: 'ipo_id', count: 1 }] }) },
        notify: vi.fn(), mergedBy: 'x', allowProd: true,
      });
      expect(out[0].result).toBe('HELD_CHILD_DATA');
      expect(out[0].detail).toContain(table);
      expect(calls).toHaveLength(1);
    }
  });
  it('an unknown table or an unreadable dry run holds (fail closed); provenance tables alone merge', async () => {
    const run = (dry: unknown) => applyTwinPairs(mergePair(), { repo: { mergeDuplicateInto: async () => dry }, notify: vi.fn(), mergedBy: 'x', allowProd: true });
    expect((await run({ toDelete: [{ table: 'brand_new_table', col: 'ipo_id', count: 2 }] }))[0].result).toBe('HELD_CHILD_DATA');
    expect((await run({}))[0].result).toBe('HELD_CHILD_DATA');
    expect((await run({ toDelete: [{ table: 'field_sources', col: 'ipo_id', count: 9 }, { table: 'ipo_scores', col: 'ipo_id', count: 1 }] }))[0].result).toBe('MERGED');
  });
});

describe('OD-253: the survivor keeps the older page link', () => {
  it('merges when the more complete row is the newer one, taking the older link', () => {
    const p = plan([
      row({ id: 'old', createdAt: new Date('2026-08-01T00:00:00Z') }),
      row({ id: 'new', lotSize: 10, createdAt: new Date('2026-09-01T00:00:00Z') }),
    ]);
    expect(p.pairs[0]).toMatchObject({ keepId: 'new', dropId: 'old', verdict: 'MERGE', takeOlderSlug: true });
  });
});
