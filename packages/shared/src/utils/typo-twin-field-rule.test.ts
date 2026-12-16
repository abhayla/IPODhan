import { describe, it, expect } from 'vitest';
import { planTypoTwinFieldRule } from './typo-twin-field-rule';

// Real pair read from staging 2026-12-16: keep carries the exchange identity (ISIN INE1ITY01011).
const keep = { issueSize: '288540800.00', priceRangeMin: 74, priceRangeMax: 74 };
const drop = { issueSize: '304100000.00', priceRangeMin: 74, priceRangeMax: 78 };
const prov = (name: string, source = 'CHITTORGARH', confidence = 80) => [name, { fieldName: name, source, confidence }] as const;
const plan = (keepRecorded: string[], dropProv: ReturnType<typeof prov>[]) =>
  planTypoTwinFieldRule({ keep, drop, keepRecorded: new Set(keepRecorded), dropProv: new Map(dropProv), droppedId: 'drop-id' });

describe('planTypoTwinFieldRule (OD-233)', () => {
  it('survivor has a recorded source for both disagreeing groups: nothing changes', () => {
    const r = plan(['issueSize', 'priceRangeMin', 'priceRangeMax'], [prov('issueSize')]);
    expect(r.patch).toEqual([]);
    expect(r.notes).toEqual([]);
  });

  it('survivor unsourced, dropped row sourced: the dropped value replaces it with the dropped source', () => {
    const r = plan([], [prov('issueSize', 'NSE', 90), prov('priceRangeMin', 'NSE', 90), prov('priceRangeMax', 'NSE', 90)]);
    expect(r.patch.map((p) => [p.column, p.value, p.source, p.mode])).toEqual([
      ['issue_size', '304100000.00', 'NSE', 'override'],
      ['price_range_min', 74, 'NSE', 'override'],
      ['price_range_max', 78, 'NSE', 'override'],
    ]);
  });

  it('neither row has a recorded source: the survivor value is blanked and named, never guessed', () => {
    const r = plan([], []);
    expect(r.patch.map((p) => [p.column, p.value, p.mode])).toEqual([
      ['issue_size', null, 'blank'],
      ['price_range_min', null, 'blank'],
      ['price_range_max', null, 'blank'],
    ]);
    expect(r.notes.join(' ')).toMatch(/issue size/);
    expect(r.notes.join(' ')).toMatch(/price band/);
  });

  it('only the disagreeing group is touched: sourced issue size stays, unsourced band is blanked', () => {
    const r = plan(['issueSize'], []);
    expect(r.patch.map((p) => p.column)).toEqual(['price_range_min', 'price_range_max']);
  });

  it('values within 1 percent agree: no patch', () => {
    const r = planTypoTwinFieldRule({
      keep: { issueSize: 100, priceRangeMin: 10, priceRangeMax: 11 },
      drop: { issueSize: 100.5, priceRangeMin: 10, priceRangeMax: 11 },
      keepRecorded: new Set(),
      dropProv: new Map(),
      droppedId: 'd',
    });
    expect(r.patch).toEqual([]);
  });

  it('one side blank is not a disagreement', () => {
    const r = planTypoTwinFieldRule({
      keep: { issueSize: null, priceRangeMin: 10, priceRangeMax: 11 },
      drop: { issueSize: 100, priceRangeMin: 10, priceRangeMax: null },
      keepRecorded: new Set(),
      dropProv: new Map(),
      droppedId: 'd',
    });
    expect(r.patch).toEqual([]);
  });
  it('survivor band end entered by an admin, other end unsourced, dropped unsourced: held, never blanked', () => {
    const r = planTypoTwinFieldRule({ keep, drop, keepRecorded: new Set(['issueSize', 'priceRangeMin']), keepSources: new Map([['issueSize', 'NSE'], ['priceRangeMin', 'ADMIN']]), dropProv: new Map(), droppedId: 'drop-id' });
    expect(r.patch).toEqual([]);
    expect(r.hold.join(' ')).toMatch(/price band/);
  });

  it('dropped row holds an ADMIN band end the merge would delete: held', () => {
    const r = planTypoTwinFieldRule({ keep, drop, keepRecorded: new Set(['issueSize']), keepSources: new Map([['issueSize', 'NSE']]), dropProv: new Map([prov('priceRangeMin', 'ADMIN', 100)]), droppedId: 'drop-id' });
    expect(r.hold.join(' ')).toMatch(/price band/);
  });

  it('admin issue size on the dropped row alone is carried whole, not held', () => {
    const r = planTypoTwinFieldRule({ keep, drop, keepRecorded: new Set(['priceRangeMin', 'priceRangeMax']), keepSources: new Map(), dropProv: new Map([prov('issueSize', 'ADMIN', 100)]), droppedId: 'drop-id' });
    expect(r.hold).toEqual([]);
    expect(r.patch.map((p) => [p.column, p.source])).toEqual([['issue_size', 'ADMIN']]);
  });
  it('survivor fully sourced but the dropped row holds an ADMIN band end: held, the admin value is not lost silently', () => {
    const r = planTypoTwinFieldRule({ keep, drop, keepRecorded: new Set(['issueSize', 'priceRangeMin', 'priceRangeMax']), keepSources: new Map([['issueSize', 'NSE'], ['priceRangeMin', 'NSE'], ['priceRangeMax', 'NSE']]), dropProv: new Map([prov('priceRangeMax', 'ADMIN', 100)]), droppedId: 'drop-id' });
    expect(r.hold.join(' ')).toMatch(/price band/);
  });
});
