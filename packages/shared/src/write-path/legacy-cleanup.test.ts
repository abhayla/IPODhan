import { describe, it, expect } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { applyLegacyFill, legacyCleanupAuditRow, planLegacyFills, LEGACY_CLEANUP_ACTION, type LegacyFill } from './legacy-cleanup';
import { planLegacyRows } from './legacy-rows';
import type { FieldCell } from './field-cell';

const ID = '11111111-1111-4111-8111-111111111111';
const PAGE = 'https://www.chittorgarh.com/ipo/x-ipo/1/';
const NOW = new Date('2026-12-18T10:00:00Z');
const st = (value: unknown, quote = 'q'): FieldCell => ({ status: 'STATED', value, quote, pageLink: PAGE });

function fillsFor(stored: Record<string, unknown>, cells: Record<string, FieldCell>) {
  const plan = planLegacyRows({ ipoId: ID, stored: stored as never, pageLink: PAGE, cells, now: NOW });
  return planLegacyFills(plan, cells);
}

describe('planLegacyFills (D49)', () => {
  it('fills only blanks: a differing or matching stored value yields no fill', () => {
    const fills = fillsFor(
      { lot_size: 800, face_value: 10, isin: null, allotment_date: null },
      { lot_size: st(1600), face_value: st(10), isin: st('INE1HK501016'), allotment_date: st('2026-01-05') }
    );
    expect(fills.map((f) => f.field)).toEqual(['isin', 'allotment_date']);
  });
  it('refuses a value the column cannot hold instead of rounding it', () => {
    expect(fillsFor({ face_value: null }, { face_value: st(2.5) })).toEqual([]);
    expect(fillsFor({ isin: null }, { isin: st('not-an-isin') })).toEqual([]);
    expect(fillsFor({ lot_size: null }, { lot_size: st(0) })).toEqual([]);
  });
  it('makes no fill from a failed or empty read', () => {
    expect(fillsFor({ isin: null }, { isin: { status: 'FAILED', errorCode: 'HTTP_500' } })).toEqual([]);
    expect(fillsFor({ isin: null }, { isin: { status: 'NOT_FOUND', value: null } })).toEqual([]);
  });
});

describe('applyLegacyFill SQL', () => {
  const dialect = new PgDialect();
  async function sqlOf(fill: LegacyFill) {
    let text = '';
    let params: unknown[] = [];
    const ok = await applyLegacyFill({ execute: async (q: never) => { const r = dialect.sqlToQuery(q); text = r.sql; params = r.params; return { rows: [{ id: ID }] }; } }, ID, fill);
    return { ok, text, params };
  }
  it('can only touch a blank column of a listed, unlocked, visible row', async () => {
    const { ok, text, params } = await sqlOf({ field: 'lot_size', column: 'lot_size', value: 1600, quote: null });
    expect(ok).toBe(true);
    expect(text).toContain('lot_size IS NULL');
    expect(text).toContain("status = 'LISTED'");
    expect(text).toContain('scraper_locked IS NOT TRUE');
    expect(text).toContain('hidden_at IS NULL');
    expect(text).toContain('field_protection_metadata');
    expect(text).toContain('p.is_protected');
    expect(text.match(/\bSET\b/g)).toHaveLength(1);
    expect(params).toContain(1600);
    expect(params).toContain('lotSize');
  });
  it('treats an empty ISIN as blank, and nothing else as blank', async () => {
    const isin = await sqlOf({ field: 'isin', column: 'isin', value: 'INE1HK501016', quote: null });
    expect(isin.text).toContain("btrim(isin) = ''");
    const fv = await sqlOf({ field: 'face_value', column: 'face_value', value: 10, quote: null });
    expect(fv.text).not.toContain('btrim');
  });
  it('throws on a column outside the allowed list and reports no change when no row matched', async () => {
    await expect(applyLegacyFill({ execute: async () => ({ rows: [] }) }, ID, { field: 'lot_size', column: 'status', value: 1, quote: null })).rejects.toThrow();
    expect(await applyLegacyFill({ execute: async () => ({ rows: [] }) }, ID, { field: 'lot_size', column: 'lot_size', value: 1, quote: null })).toBe(false);
  });
});

describe('legacyCleanupAuditRow', () => {
  it('logs a LEGACY_CLEANUP entry with the old value null, the new value, and the decision', () => {
    const r = legacyCleanupAuditRow(ID, { field: 'isin', column: 'isin', value: 'INE1HK501016', quote: 'ISIN INE1HK501016' }, PAGE);
    expect(r.actionType).toBe(LEGACY_CLEANUP_ACTION);
    expect(r.oldValue).toBeNull();
    expect(r.newValue).toBe('INE1HK501016');
    expect(r.details.decision).toBe('D49');
  });
});
