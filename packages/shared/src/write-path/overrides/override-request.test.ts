import { describe, expect, it } from 'vitest';
import {
  checkOverrideRequest,
  checkRuleChange,
  previewOverride,
  splitFieldKey,
  OVERRIDE_GROUP_MAX,
  type OverrideRequest,
} from './override-request';

const TODAY = '2026-12-18';
const ok: OverrideRequest = {
  fieldKey: 'ipos.open_date',
  decision: 'ADMIN_WINS',
  value: '2026-12-22',
  reason: 'NSE notice moved the opening date',
  ipoIds: ['a'],
};
const codes = (r: OverrideRequest) => checkOverrideRequest(r, TODAY).map((i) => i.code);

describe('checkOverrideRequest', () => {
  it('accepts a complete single-IPO value request and a source-order request', () => {
    expect(codes(ok)).toEqual([]);
    expect(codes({ ...ok, decision: 'SOURCE_ORDER', value: undefined, sourceOrder: ['BSE', 'CHITTORGARH'] })).toEqual([]);
  });
  it('refuses a missing or short reason (the ADMIN claim minimum)', () => {
    expect(codes({ ...ok, reason: '' })).toContain('OVERRIDE_REASON_SHORT');
    expect(codes({ ...ok, reason: 'fix it now' })).toContain('OVERRIDE_REASON_SHORT');
    expect(codes({ ...ok, reason: '                    ' })).toContain('OVERRIDE_REASON_SHORT');
  });
  it('refuses empty values and unreadable dates or numbers', () => {
    for (const value of [null, undefined, '', '  ']) expect(codes({ ...ok, value })).toContain('OVERRIDE_VALUE_MISSING');
    for (const value of ['2026-02-30', '22/12', 20261222]) expect(codes({ ...ok, value })).toContain('OVERRIDE_VALUE_REJECTED');
    const lot = { ...ok, fieldKey: 'ipos.lot_size' };
    expect(codes({ ...lot, value: 'abc' })).toContain('OVERRIDE_VALUE_REJECTED');
    expect(codes({ ...lot, value: '600' })).toEqual([]);
    expect(codes({ ...lot, value: 0 })).toContain('OVERRIDE_VALUE_REJECTED');
  });
  it('lets fields without rules yet pass through', () => {
    expect(codes({ ...ok, fieldKey: 'ipo_details.registrar_name', value: 'KFin' })).toEqual([]);
  });
  it('refuses bad or unsupported fields and decisions', () => {
    expect(codes({ ...ok, fieldKey: 'open_date' })).toContain('OVERRIDE_FIELD_INVALID');
    expect(codes({ ...ok, fieldKey: 'ipos.open date; drop' })).toContain('OVERRIDE_FIELD_INVALID');
    expect(codes({ ...ok, fieldKey: 'financial_data.revenue' })).toContain('OVERRIDE_TABLE_UNSUPPORTED');
    expect(codes({ ...ok, decision: 'NOPE' as never })).toContain('OVERRIDE_DECISION_INVALID');
  });
  it('checks the source order: known sources, each once, no ADMIN or LEGACY', () => {
    const so = { ...ok, decision: 'SOURCE_ORDER' as const, value: undefined };
    for (const sourceOrder of [[], ['BSE', 'BSE'], ['ADMIN'], ['LEGACY', 'NSE'], ['TWITTER']]) {
      expect(codes({ ...so, sourceOrder })).toContain('OVERRIDE_ORDER_INVALID');
    }
  });
  it('bounds the group', () => {
    expect(codes({ ...ok, ipoIds: [] })).toContain('OVERRIDE_NO_IPO');
    const many = Array.from({ length: OVERRIDE_GROUP_MAX + 1 }, (_, i) => String(i));
    expect(codes({ ...ok, ipoIds: many })).toContain('OVERRIDE_GROUP_TOO_LARGE');
  });
});

describe('previewOverride', () => {
  const row = (o: object) => ({ ipoId: 'x', companyName: 'X Ltd', shownValue: '2026-12-18', winnerSource: 'NSE', existing: undefined, ...o });
  const req = { decision: 'ADMIN_WINS' as const, value: '2026-12-20' };
  it('labels each IPO for a value decision', () => {
    const out = previewOverride(
      [
        row({ ipoId: '1' }),
        row({ ipoId: '2', shownValue: '2026-12-20' }),
        row({ ipoId: '3', existing: { decision: 'ADMIN_WINS', value: '2026-12-19' } }),
        row({ ipoId: '4', existing: { decision: 'ADMIN_WINS', value: '2026-12-20' } }),
        row({ ipoId: '5', existing: { decision: 'SOURCE_ORDER', sourceOrder: ['NSE'] } }),
      ],
      req
    );
    expect(out.map((r) => r.change)).toEqual(['NEW_OVERRIDE', 'NO_CHANGE', 'REPLACES_OVERRIDE', 'NO_CHANGE', 'REPLACES_OVERRIDE']);
  });
  it('compares source orders exactly', () => {
    const o = { decision: 'SOURCE_ORDER' as const, sourceOrder: ['BSE', 'NSE'] };
    const out = previewOverride(
      [row({ ipoId: '1', existing: { decision: 'SOURCE_ORDER', sourceOrder: ['BSE', 'NSE'] } }), row({ ipoId: '2', existing: { decision: 'SOURCE_ORDER', sourceOrder: ['NSE', 'BSE'] } }), row({ ipoId: '3' })],
      o
    );
    expect(out.map((r) => r.change)).toEqual(['NO_CHANGE', 'REPLACES_OVERRIDE', 'NEW_OVERRIDE']);
  });
});

describe('rule change record', () => {
  it('needs a reason and a real change', () => {
    const base = { ruleSet: 'NSE_SME', changedBy: 'abhay', reason: 'BSE feed unreliable lately', oldOrder: ['NSE', 'CHITTORGARH'], newOrder: ['CHITTORGARH', 'NSE'] };
    expect(checkRuleChange(base)).toEqual([]);
    expect(checkRuleChange({ ...base, reason: 'x' }).length).toBe(1);
    expect(checkRuleChange({ ...base, newOrder: base.oldOrder }).length).toBe(1);
  });
  it('splits field keys', () => {
    expect(splitFieldKey('ipos.open_date')).toEqual({ table: 'ipos', column: 'open_date' });
    expect(splitFieldKey('a.b.c')).toBeNull();
  });
});
