import { describe, it, expect } from 'vitest';
import { buildLegacyRow, classifyField, planLegacyRows, sameValue } from './legacy-rows';
import { checkSourceRow } from './source-row';
import type { FieldCell } from './field-cell';

const ID = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-12-17T20:00:00Z');
const PAGE = 'https://www.chittorgarh.com/ipo/modern-diagnostic-ipo/2276/';
const stated = (value: unknown, quote: string): FieldCell => ({ status: 'STATED', value, quote, pageLink: PAGE });

describe('classifyField (D23)', () => {
  it('confirms a matching value, whatever the number format', () => {
    expect(classifyField('lot_size', 1600, stated(1600, 'Lot Size 1,600 Shares'))).toBe('CONFIRMED');
    expect(classifyField('lot_size', '1600', stated(1600, 'Lot Size 1,600 Shares'))).toBe('CONFIRMED');
  });
  it('fills a blank stored value', () => {
    expect(classifyField('isin', null, stated('INE1HK501016', 'ISIN INE1HK501016'))).toBe('FILLED');
  });
  it('sends a differing value to review, never replaces it', () => {
    expect(classifyField('lot_size', 800, stated(1600, 'Lot Size 1,600 Shares'))).toBe('REVIEW');
  });
  it('keeps the stored value when Chittorgarh prints nothing, and tells a failed read apart', () => {
    expect(classifyField('face_value', 10, { status: 'NOT_FOUND', value: null })).toBe('NO_SOURCE');
    expect(classifyField('face_value', null, { status: 'NOT_FOUND', value: null })).toBe('BOTH_BLANK');
    expect(classifyField('face_value', 10, { status: 'FAILED', errorCode: 'HTTP_500' })).toBe('SOURCE_FAILED');
    expect(classifyField('face_value', 10, undefined)).toBe('NO_SOURCE');
  });
  it('compares isin case-insensitively and dates exactly', () => {
    expect(sameValue('isin', 'ine1hk501016', 'INE1HK501016')).toBe(true);
    expect(sameValue('allotment_date', '2026-01-05', '2026-01-06')).toBe(false);
  });
});

describe('buildLegacyRow', () => {
  it('keeps only non-blank stored values and passes the source-row check', () => {
    const row = buildLegacyRow(ID, { lot_size: 1600, isin: '', face_value: null, allotment_date: '2026-01-05' }, NOW)!;
    expect(Object.keys(row.fields)).toEqual(['lot_size', 'allotment_date']);
    expect(row.sourceType).toBe('LEGACY');
    expect(row.publishedDate).toBe('2026-12-18'); // IST date, not the UTC date
    expect(checkSourceRow(row).ok).toBe(true);
  });
  it('makes no row when nothing is stored', () => {
    expect(buildLegacyRow(ID, {}, NOW)).toBeNull();
  });
});

describe('LEGACY row check', () => {
  it('rejects a LEGACY cell that carries no reason (nothing is accepted on trust)', () => {
    const row = { ...buildLegacyRow(ID, { lot_size: 1600 }, NOW)! };
    row.fields = { lot_size: { status: 'STATED', value: 1600 } };
    const c = checkSourceRow(row);
    expect(c.ok).toBe(false);
  });
});

describe('planLegacyRows', () => {
  const cells = {
    lot_size: stated(1600, 'Lot Size 1,600 Shares'),
    face_value: stated(10, 'Face Value ₹10 per share'),
    isin: stated('INE1HK501016', 'ISIN INE1HK501016'),
    allotment_date: { status: 'NOT_FOUND', value: null } as FieldCell,
  };
  it('counts confirmed, filled and review per field and lists the review items', () => {
    const plan = planLegacyRows({ ipoId: ID, stored: { lot_size: 1600, face_value: 5 }, pageLink: PAGE, cells, now: NOW });
    expect(plan.outcomes).toEqual({ lot_size: 'CONFIRMED', face_value: 'REVIEW', isin: 'FILLED', allotment_date: 'BOTH_BLANK' });
    expect(plan.review).toEqual([{ field: 'face_value', stored: 5, chittorgarh: 10, quote: 'Face Value ₹10 per share' }]);
    expect(plan.chittorgarhRow?.dateUnknown).toBe(true);
    expect(plan.issues).toEqual([]);
  });
  it('does not file a differing value as a Chittorgarh answer (D23: review, no automatic change)', () => {
    const plan = planLegacyRows({ ipoId: ID, stored: { lot_size: 800 }, pageLink: PAGE, cells, now: NOW });
    expect(plan.review.map((r) => r.field)).toEqual(['lot_size']);
    expect(Object.keys(plan.chittorgarhRow!.fields)).not.toContain('lot_size');
    expect(plan.chittorgarhRow!.fields).toHaveProperty('isin');
  });
  it('files no Chittorgarh row when the page stated nothing, and marks a failed field PARTIAL', () => {
    const failed = { lot_size: { status: 'FAILED', errorCode: 'HTTP_500' } as FieldCell };
    const plan = planLegacyRows({ ipoId: ID, stored: { lot_size: 1600 }, pageLink: PAGE, cells: failed, now: NOW });
    expect(plan.chittorgarhRow).toBeNull();
    expect(plan.chittorgarhReadStatus).toBe('PARTIAL');
    expect(plan.outcomes.lot_size).toBe('SOURCE_FAILED');
  });
  it('rejects a Chittorgarh row whose value is not in its quote (nothing is corrected)', () => {
    const bad = { ...cells, lot_size: stated(1785, 'Lot Size 1,600 Shares') };
    const plan = planLegacyRows({ ipoId: ID, stored: {}, pageLink: PAGE, cells: bad, now: NOW });
    expect(plan.chittorgarhRow).toBeNull();
    expect(plan.issues.map((i) => i.code)).toEqual(['VALUE_NOT_IN_QUOTE']);
  });
  it('still makes the LEGACY row when the page could not be read', () => {
    const plan = planLegacyRows({ ipoId: ID, stored: { lot_size: 1600 }, pageLink: null, cells: null, now: NOW });
    expect(plan.legacyRow?.sourceType).toBe('LEGACY');
    expect(plan.chittorgarhRow).toBeNull();
    expect(plan.outcomes.lot_size).toBe('NO_SOURCE');
  });
});
