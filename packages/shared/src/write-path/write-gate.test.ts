import { describe, it, expect, beforeEach, vi } from 'vitest';
import { evaluateWrite, shadowGate, getShadowCounters, resetShadowCounters, type CandidateWrite } from './write-gate';

vi.mock('../logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object') {
    Object.values(obj as object).forEach(deepFreeze);
    Object.freeze(obj);
  }
  return obj;
}

const good: CandidateWrite = {
  door: 'test-door',
  source: 'NSE',
  fields: { lotSize: 100 },
  evidence: { lotSize: { quote: 'Lot size: 100 shares', pageLink: 'https://www.nseindia.com/x' } },
};

describe('evaluateWrite', () => {
  it('passes a stated value with a quote and a location', () => {
    expect(evaluateWrite(good)).toEqual({ wouldRefuse: false, issues: [] });
  });

  it('would refuse a value with no quote and no location, per field', () => {
    const v = evaluateWrite({ door: 'd', source: 'NSE', fields: { lotSize: 100, issuePrice: 55 } });
    expect(v.wouldRefuse).toBe(true);
    expect(v.issues.map((i) => [i.field, i.code])).toEqual([
      ['lotSize', 'STATED_QUOTE_MISSING'],
      ['issuePrice', 'STATED_QUOTE_MISSING'],
    ]);
  });

  it('would refuse a value that is only a cut-off piece of its quote (1,785 vs 178)', () => {
    const v = evaluateWrite({ door: 'd', source: 'RHP', fields: { issueSize: 178 }, evidence: { issueSize: { quote: 'Issue size 1,785 crore', page: 4 } } });
    expect(v.issues.map((i) => i.code)).toEqual(['VALUE_NOT_IN_QUOTE']);
  });

  it('would refuse a write that names no source', () => {
    const v = evaluateWrite({ ...good, source: '  ' });
    expect(v.issues.map((i) => i.code)).toEqual(['GATE_SOURCE_MISSING']);
  });

  it('treats null as a not-found cell and skips undefined and bookkeeping columns', () => {
    const v = evaluateWrite({ door: 'd', source: 'NSE', fields: { lotSize: null, issuePrice: undefined, updatedAt: new Date() } });
    expect(v).toEqual({ wouldRefuse: false, issues: [] });
  });
});

describe('shadowGate is log only', () => {
  beforeEach(() => resetShadowCounters());

  it('leaves the candidate byte-identical (deep-frozen input, JSON before == after)', () => {
    const candidate = deepFreeze({ door: 'd', source: 'NSE', ipoId: 'x', fields: { lotSize: 100, companyName: 'Acme Ltd', openDate: new Date('2026-12-01T00:00:00Z') } });
    const before = JSON.stringify(candidate);
    expect(() => shadowGate(candidate)).not.toThrow();
    expect(JSON.stringify(candidate)).toBe(before);
  });

  it('never throws, even when reading a field throws', () => {
    const fields = {};
    Object.defineProperty(fields, 'lotSize', { enumerable: true, get() { throw new Error('boom'); } });
    expect(() => shadowGate({ door: 'd', source: 'NSE', fields })).not.toThrow();
  });

  it('counts writes and would-refuse per door and source, by code', () => {
    shadowGate({ door: 'a', source: 'NSE', fields: { lotSize: 100 } });
    shadowGate({ door: 'a', source: 'NSE', fields: { lotSize: 100, issuePrice: 5 } });
    shadowGate({ ...good, door: 'a', source: 'BSE' });
    shadowGate({ door: 'b', source: undefined, fields: {} });
    const c = getShadowCounters();
    expect(c['a|NSE']).toEqual({ writes: 2, wouldRefuse: 2, byCode: { STATED_QUOTE_MISSING: 3 } });
    expect(c['a|BSE']).toEqual({ writes: 1, wouldRefuse: 0, byCode: {} });
    expect(c['b|(none)']).toEqual({ writes: 1, wouldRefuse: 1, byCode: { GATE_SOURCE_MISSING: 1 } });
  });
});

describe('onlyFields and skipFields', () => {
  it('checks only the claimed columns and skips context columns', () => {
    const fields = { companyName: 'Acme Ltd', lotSize: 100, status: 'OPEN' };
    expect(evaluateWrite({ door: 'd', source: 'DRHP', fields, onlyFields: ['lotSize'] }).issues.map((i) => i.field)).toEqual(['lotSize']);
    expect(evaluateWrite({ door: 'd', source: 'DRHP', fields, skipFields: ['companyName', 'status'] }).issues.map((i) => i.field)).toEqual(['lotSize']);
  });
});
