import { describe, expect, it } from 'vitest';
import { decideEarlyJoin, sameCompanySimilarity, type JoinRow } from './early-row';
import { DEFAULT_IDENTITY_RULES as R } from './rules';

const record = { name: 'Transline Technologies Limited', segment: 'MAINBOARD', openDate: '2026-12-28', priceMin: 100, priceMax: 105 };
const row = (id: string, name: string, over: Partial<JoinRow> = {}): JoinRow =>
  ({ id, name, segment: 'MAINBOARD', openDate: '2026-12-28', priceMin: 100, priceMax: 105, early: true, unkeyed: true, ...over });

describe('early page join decision (OD-255 / OD-256)', () => {
  it('does not read a shared industry word as the same company', () => {
    expect(sameCompanySimilarity('Aegeus Technologies', 'Transline Technologies')).toBeLessThan(R['early.name_min']);
    expect(sameCompanySimilarity('Oneindig Technologies', 'Conceptia Technologies')).toBeLessThan(R['early.name_min']);
    expect(sameCompanySimilarity('Shriram Food Industry', 'Shriram Food Industry Limited')).toBe(1);
  });

  it('joins the one early page of the same company, also when the date moved', () => {
    expect(decideEarlyJoin({ ...record, openDate: '2027-01-08' }, [row('t', 'Transline Technologies'), row('a', 'Aegeus Technologies', { early: false, unkeyed: false })], R))
      .toEqual({ verdict: 'BIND', id: 't' });
  });

  it('holds on a contradiction and on two equal pages', () => {
    expect(decideEarlyJoin({ ...record, priceMax: 140 }, [row('t', 'Transline Technologies')], R)).toMatchObject({ verdict: 'HOLD', reason: 'BAND_CONTRADICTS' });
    expect(decideEarlyJoin(record, [row('t', 'Transline Technologies'), row('u', 'Transline Technologies Ltd')], R)).toMatchObject({ verdict: 'HOLD', reason: 'NOT_AHEAD' });
  });

  it('holds another name on the same segment, date and band; leaves anything else alone', () => {
    expect(decideEarlyJoin(record, [row('k', 'Kamal Foods')], R)).toEqual({ verdict: 'HOLD', reason: 'SAME_FACTS_OTHER_NAME', ids: ['k'] });
    expect(decideEarlyJoin({ ...record, priceMax: 110 }, [row('k', 'Kamal Foods')], R)).toEqual({ verdict: 'NONE' });
  });

  it('leaves the record alone when a row that already has this exchange key is clearly the closer name', () => {
    expect(decideEarlyJoin(record, [row('o', 'Transline Technologies', { early: false, unkeyed: false }), row('e', 'Translink Technologies')], R)).toEqual({ verdict: 'NONE' });
  });

  it('needs the lead over every row, also one just under the name floor (OD-255)', () => {
    const balaji = { name: 'Shree Balaji Foods', segment: 'SME', openDate: '2026-12-28' };
    const rows = [row('m', 'Shree Balaji Metals', { segment: 'SME' }), row('r', 'Shri Ram Foods', { segment: 'SME' })];
    expect(sameCompanySimilarity(balaji.name, 'Shri Ram Foods')).toBeLessThan(R['early.name_min']);
    expect(decideEarlyJoin(balaji, rows, R)).toMatchObject({ verdict: 'HOLD', reason: 'NOT_AHEAD' });
  });

  it('follows the admin answer: same company joins that page, different company never does (row E-early-join-hold-release)', () => {
    const other = { ...record, priceMax: 140 };
    const pages = [row('t', 'Transline Technologies')];
    expect(decideEarlyJoin(other, pages, R, { sameAs: 't', notIds: [] })).toEqual({ verdict: 'BIND', id: 't' });
    expect(decideEarlyJoin(other, pages, R, { sameAs: null, notIds: ['t'] })).toEqual({ verdict: 'NONE' });
    expect(decideEarlyJoin(record, [row('k', 'Kamal Foods')], R, { sameAs: null, notIds: ['k'] })).toEqual({ verdict: 'NONE' });
    // A page that is no longer joinable (hidden, withdrawn) is judged as before.
    expect(decideEarlyJoin(other, pages, R, { sameAs: 'gone', notIds: [] })).toMatchObject({ verdict: 'HOLD' });
  });
});
