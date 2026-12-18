import { describe, it, expect } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { assertFillReplacedBlank, legacyFillStatement, legacyCleanupAuditRow, planLegacyFills, LEGACY_CLEANUP_ACTION, type LegacyFill } from './legacy-cleanup';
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

describe('legacyFillStatement', () => {
  const dialect = new PgDialect();
  const parts = (fill: LegacyFill) => {
    const st = legacyFillStatement(fill);
    return { guard: dialect.sqlToQuery(st.guard), set: dialect.sqlToQuery(st.set), columns: st.columns };
  };
  it('can only touch a blank column of a listed, visible, unprotected row', () => {
    const { guard, set, columns } = parts({ field: 'lot_size', column: 'lot_size', value: 1600, quote: null });
    expect(guard.sql).toContain('lot_size IS NULL');
    expect(guard.sql).toContain("status = 'LISTED'");
    expect(guard.sql).toContain('hidden_at IS NULL');
    expect(guard.sql).toContain('field_protection_metadata');
    expect(guard.sql).toContain('p.is_protected');
    expect(guard.params).toContain('lotSize');
    expect(set.sql).toContain('lot_size =');
    expect(set.params).toContain(1600);
    expect(columns).toEqual(['lot_size']);
  });
  it('treats an empty ISIN as blank, and nothing else as blank', () => {
    expect(parts({ field: 'isin', column: 'isin', value: 'INE1HK501016', quote: null }).guard.sql).toContain("btrim(isin) = ''");
    expect(parts({ field: 'face_value', column: 'face_value', value: 10, quote: null }).guard.sql).not.toContain('btrim');
  });
  it('throws on a column outside the allowed list', () => {
    expect(() => legacyFillStatement({ field: 'lot_size', column: 'status', value: 1, quote: null })).toThrow();
  });
});

describe('legacyCleanupAuditRow old value', () => {
  it('records the value the update returned as the old one', () => {
    const r = legacyCleanupAuditRow(ID, { field: 'isin', column: 'isin', value: 'INE1HK501016', quote: null }, PAGE, '');
    expect(r.oldValue).toBe('');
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

describe('assertFillReplacedBlank', () => {
  it('accepts a blank old value and returns it', () => {
    expect(assertFillReplacedBlank([{ field: 'isin', before: null }], 'isin')).toBeNull();
    expect(assertFillReplacedBlank([{ field: 'isin', before: '  ' }], 'isin')).toBe('  ');
  });
  it('throws on a non-blank old value, so the fill rolls back', () => {
    expect(() => assertFillReplacedBlank([{ field: 'lot_size', before: '800' }], 'lot_size')).toThrow(/overwritten/);
  });
  it('throws when the update returned no entry for the column', () => {
    expect(() => assertFillReplacedBlank([], 'isin')).toThrow(/no old value/);
  });
});
