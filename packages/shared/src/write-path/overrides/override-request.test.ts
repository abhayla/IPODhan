import { describe, expect, it } from 'vitest';
import {
  checkOverrideRequest,
  checkRuleChange,
  previewOverride,
  splitFieldKey,
  OVERRIDE_GROUP_MAX,
} from './override-request';

const ok = { fieldKey: 'ipos.open_date', value: '2026-12-20', reason: 'NSE notice moved the date', ipoIds: ['a'] };
const codes = (r: Parameters<typeof checkOverrideRequest>[0]) => checkOverrideRequest(r).map((i) => i.code);

describe('checkOverrideRequest', () => {
  it('accepts a complete single-IPO request', () => expect(codes(ok)).toEqual([]));
  it('refuses a missing or short reason', () => {
    expect(codes({ ...ok, reason: '' })).toContain('OVERRIDE_REASON_SHORT');
    expect(codes({ ...ok, reason: 'fix it' })).toContain('OVERRIDE_REASON_SHORT');
    expect(codes({ ...ok, reason: '         ' })).toContain('OVERRIDE_REASON_SHORT');
  });
  it('refuses empty values', () => {
    for (const value of [null, undefined, '', '  ']) expect(codes({ ...ok, value })).toContain('OVERRIDE_VALUE_MISSING');
    expect(codes({ ...ok, value: 0 })).toEqual([]);
    expect(codes({ ...ok, value: false })).toEqual([]);
  });
  it('refuses bad or unsupported fields', () => {
    expect(codes({ ...ok, fieldKey: 'open_date' })).toContain('OVERRIDE_FIELD_INVALID');
    expect(codes({ ...ok, fieldKey: 'ipos.open date; drop' })).toContain('OVERRIDE_FIELD_INVALID');
    expect(codes({ ...ok, fieldKey: 'financial_data.revenue' })).toContain('OVERRIDE_TABLE_UNSUPPORTED');
  });
  it('checks date fields', () => {
    expect(codes({ ...ok, value: '2026-02-30' })).toContain('OVERRIDE_DATE_INVALID');
    expect(codes({ ...ok, value: '20/12/2026' })).toContain('OVERRIDE_DATE_INVALID');
    expect(codes({ ...ok, fieldKey: 'ipos.issue_size', value: 'abc' })).toEqual([]);
  });
  it('bounds the group', () => {
    expect(codes({ ...ok, ipoIds: [] })).toContain('OVERRIDE_NO_IPO');
    const many = Array.from({ length: OVERRIDE_GROUP_MAX + 1 }, (_, i) => String(i));
    expect(codes({ ...ok, ipoIds: many })).toContain('OVERRIDE_GROUP_TOO_LARGE');
  });
});

describe('previewOverride', () => {
  const row = (o: object) => ({ ipoId: 'x', companyName: 'X Ltd', shownValue: '2026-12-18', winnerSource: 'NSE', existingOverride: undefined, ...o });
  it('labels each IPO', () => {
    const out = previewOverride(
      [row({ ipoId: '1' }), row({ ipoId: '2', shownValue: '2026-12-20' }), row({ ipoId: '3', existingOverride: '2026-12-19' }), row({ ipoId: '4', existingOverride: '2026-12-20' })],
      '2026-12-20'
    );
    expect(out.map((r) => r.change)).toEqual(['NEW_OVERRIDE', 'NO_CHANGE', 'REPLACES_OVERRIDE', 'NO_CHANGE']);
  });
});

describe('rule change record', () => {
  it('needs a reason and a real change', () => {
    const base = { ruleSet: 'NSE_SME', changedBy: 'abhay', reason: 'BSE feed unreliable', oldOrder: ['NSE', 'CHITTORGARH'], newOrder: ['CHITTORGARH', 'NSE'] };
    expect(checkRuleChange(base)).toEqual([]);
    expect(checkRuleChange({ ...base, reason: 'x' }).length).toBe(1);
    expect(checkRuleChange({ ...base, newOrder: base.oldOrder }).length).toBe(1);
  });
  it('splits field keys', () => {
    expect(splitFieldKey('ipos.open_date')).toEqual({ table: 'ipos', column: 'open_date' });
    expect(splitFieldKey('a.b.c')).toBeNull();
  });
});
