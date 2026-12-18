import { describe, it, expect, beforeEach, vi } from 'vitest';
import { evaluateWrite, shadowGate, getShadowCounters, resetShadowCounters, flushShadowCounters, getShadowGateErrorCount, type CandidateWrite } from './write-gate';
import { logger } from '../logger';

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

describe('gate errors are warned, not swallowed', () => {
  beforeEach(() => { resetShadowCounters(); vi.mocked(logger.warn).mockClear(); });

  const throwing = (): CandidateWrite => {
    const fields = {};
    Object.defineProperty(fields, 'lotSize', { enumerable: true, get() { throw new Error('boom'); } });
    return { door: 'bad-door', source: 'NSE', fields };
  };

  it('warns on the first caught error with the door and cause, and still never throws', () => {
    expect(() => shadowGate(throwing())).not.toThrow();
    expect(getShadowGateErrorCount()).toBe(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.warn).mock.calls[0][0]).toMatchObject({ door: 'bad-door', error: 'boom' });
  });

  it('does not flood: second to 99th error are silent, the 100th warns again', () => {
    for (let i = 0; i < 100; i++) shadowGate(throwing());
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it('flush reports the error total once, so a run with a broken gate is visible at its end', () => {
    shadowGate(throwing());
    vi.mocked(logger.warn).mockClear();
    flushShadowCounters();
    expect(vi.mocked(logger.warn).mock.calls.some(([o]) => (o as { gateErrors?: number }).gateErrors === 1)).toBe(true);
  });

  it('flush resets the error total, so a second flush in the same process does not repeat it', () => {
    shadowGate(throwing());
    flushShadowCounters();
    vi.mocked(logger.warn).mockClear();
    flushShadowCounters();
    expect(getShadowGateErrorCount()).toBe(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('onlyFields and skipFields', () => {
  it('checks only the claimed columns and skips context columns', () => {
    const fields = { companyName: 'Acme Ltd', lotSize: 100, status: 'OPEN' };
    expect(evaluateWrite({ door: 'd', source: 'DRHP', fields, onlyFields: ['lotSize'] }).issues.map((i) => i.field)).toEqual(['lotSize']);
    expect(evaluateWrite({ door: 'd', source: 'DRHP', fields, skipFields: ['companyName', 'status'] }).issues.map((i) => i.field)).toEqual(['lotSize']);
  });
});
