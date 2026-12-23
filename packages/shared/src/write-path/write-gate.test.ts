import { describe, it, expect, beforeEach, vi } from 'vitest';
import { evaluateWrite, gateWrite, WriteGateRefusedError, shadowGate, getShadowCounters, resetShadowCounters, flushShadowCounters, getShadowGateErrorCount, type CandidateWrite } from './write-gate';
import { logger } from '../logger';
import { withFetchProvenance } from './fetch-provenance';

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
  evidence: { lotSize: { quote: 'Lot size: 100 shares', pageLink: 'https://www.nseindia.com/x', sourceUrl: 'https://www.nseindia.com/x', fetchedAt: '2026-12-18T10:00:00Z' } },
};

describe('evaluateWrite', () => {
  it('passes a stated value with a quote and a location', () => {
    expect(evaluateWrite(good)).toEqual({ wouldRefuse: false, issues: [] });
  });

  it('would refuse a value with no quote and no location, per field', () => {
    const v = evaluateWrite({ door: 'd', source: 'RHP', fields: { lotSize: 100, issuePrice: 55 } });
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

describe('D48: web/API sources carry URL + fetch time, not quote + page', () => {
  const prov = { sourceUrl: 'https://www.nseindia.com/api/x', fetchedAt: new Date('2026-12-18T10:00:00Z') };
  const web = (over: Partial<CandidateWrite> = {}): CandidateWrite => ({ door: 'd', source: 'NSE', fields: { lotSize: 100 }, ...over });

  it('passes an NSE value that has URL + fetch time and no quote', () => {
    expect(evaluateWrite(web({ provenance: prov }))).toEqual({ wouldRefuse: false, issues: [] });
  });
  it('passes when the URL and time come from the surrounding scope', () => {
    expect(withFetchProvenance(prov, () => evaluateWrite(web({ source: 'CHITTORGARH' })))).toEqual({ wouldRefuse: false, issues: [] });
  });
  it('refuses a web value with no URL, and one with no fetch time', () => {
    expect(evaluateWrite(web()).issues.map((i) => i.code)).toEqual(['WEB_URL_MISSING']);
    expect(evaluateWrite(web({ provenance: { sourceUrl: prov.sourceUrl } })).issues.map((i) => i.code)).toEqual(['WEB_FETCH_TIME_MISSING']);
    expect(evaluateWrite(web({ provenance: { sourceUrl: 'not a url', fetchedAt: prov.fetchedAt } })).issues.map((i) => i.code)).toEqual(['WEB_URL_MISSING']);
    expect(evaluateWrite(web({ provenance: { sourceUrl: prov.sourceUrl, fetchedAt: 'garbage' } })).issues.map((i) => i.code)).toEqual(['WEB_FETCH_TIME_MISSING']);
  });
  it('a per-field URL and time override the write-level ones', () => {
    const v = evaluateWrite(web({ evidence: { lotSize: { sourceUrl: 'https://www.bseindia.com/p', fetchedAt: '2026-12-18T10:00:00Z' } } }));
    expect(v.wouldRefuse).toBe(false);
  });
  it('still refuses a document source (RHP) without quote and page, URL + time do not help', () => {
    const v = evaluateWrite({ door: 'd', source: 'RHP', fields: { lotSize: 100 }, provenance: prov });
    expect(v.issues.map((i) => i.code)).toEqual(['STATED_QUOTE_MISSING']);
  });
  it('still holds ADMIN to the existing rule (no free pass from URL + time)', () => {
    const v = evaluateWrite({ door: 'd', source: 'ADMIN', fields: { lotSize: 100 }, provenance: prov });
    expect(v.issues.map((i) => i.code)).toEqual(['STATED_QUOTE_MISSING']);
  });
  it('a web quote is optional, but a quote that lacks the value is still refused', () => {
    const e = (quote: string) => evaluateWrite(web({ provenance: prov, evidence: { lotSize: { quote } } })).issues.map((i) => i.code);
    expect(e('Lot size: 100 shares')).toEqual([]);
    expect(e('Lot size: 1,600 shares')).toEqual(['VALUE_NOT_IN_QUOTE']);
  });
  it('an empty list is no value, even with URL + time', () => {
    expect(evaluateWrite(web({ provenance: prov, fields: { leadManagers: [] } })).issues.map((i) => i.code)).toEqual(['STATED_VALUE_MISSING']);
  });
  it('a null (not found) web value needs no provenance', () => {
    expect(evaluateWrite(web({ fields: { lotSize: null } })).wouldRefuse).toBe(false);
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
    shadowGate({ door: 'a', source: 'RHP', fields: { lotSize: 100 } });
    shadowGate({ door: 'a', source: 'RHP', fields: { lotSize: 100, issuePrice: 5 } });
    shadowGate({ ...good, door: 'a', source: 'BSE' });
    shadowGate({ door: 'b', source: undefined, fields: {} });
    const c = getShadowCounters();
    expect(c['a|RHP']).toEqual({ writes: 2, wouldRefuse: 2, byCode: { STATED_QUOTE_MISSING: 3 } });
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

describe('gateWrite: enforce switches (D50)', () => {
  beforeEach(() => resetShadowCounters());
  const bad = (door: string): CandidateWrite => ({ door, source: 'RHP', fields: { lotSize: 100 } });
  const ENFORCED_DOOR_PER_GROUP: Array<[string, string, string]> = [
    ['main-merge', 'consolidation', 'WRITE_GATE_ENFORCE_MAIN_MERGE'],
    ['documents', 'filing-persister.persistFilingExtraction', 'WRITE_GATE_ENFORCE_DOCUMENTS'],
    ['fill-jobs', 'lone-leg-repair.clear', 'WRITE_GATE_ENFORCE_FILL_JOBS'],
    ['status', 'ipo-repository.update:status', 'WRITE_GATE_ENFORCE_STATUS'],
    ['admin', 'ipo-repository.update:admin', 'WRITE_GATE_ENFORCE_ADMIN'],
  ];
  const ORDER = ['WRITE_GATE_ENFORCE_MAIN_MERGE', 'WRITE_GATE_ENFORCE_DOCUMENTS', 'WRITE_GATE_ENFORCE_FILL_JOBS', 'WRITE_GATE_ENFORCE_STATUS', 'WRITE_GATE_ENFORCE_ADMIN'];
  const envUpTo = (flag: string) => Object.fromEntries(ORDER.slice(0, ORDER.indexOf(flag) + 1).map((f) => [f, 'enforce']));

  it.each(ENFORCED_DOOR_PER_GROUP)('%s door refuses a failing write only when its group is in enforce', (_group, door, flag) => {
    expect(gateWrite(bad(door), {}).refused).toBe(false);
    const r = gateWrite(bad(door), envUpTo(flag));
    expect(r.refused).toBe(true);
    expect(r.issues.map((i) => i.code)).toEqual(['STATED_QUOTE_MISSING']);
  });

  it.each(ENFORCED_DOOR_PER_GROUP)('%s door in shadow still counts the would-refuse', (_group, door) => {
    gateWrite(bad(door), {});
    expect(getShadowCounters()[`${door}|RHP`]).toMatchObject({ writes: 1, wouldRefuse: 1 });
  });

  it('one group in enforce leaves every other group in shadow', () => {
    const env = { WRITE_GATE_ENFORCE_MAIN_MERGE: 'enforce' };
    expect(gateWrite(bad('consolidation'), env).refused).toBe(true);
    for (const [, door] of ENFORCED_DOOR_PER_GROUP.slice(1)) expect(gateWrite(bad(door), env).refused).toBe(false);
  });

  it('an enforced door lets a passing write through', () => {
    const env = envUpTo('WRITE_GATE_ENFORCE_ADMIN');
    expect(gateWrite({ ...good, door: 'consolidation' }, env).refused).toBe(false);
  });

  it('the plain ipo-repository.update door and unknown doors are never refused', () => {
    const env = envUpTo('WRITE_GATE_ENFORCE_ADMIN');
    expect(gateWrite(bad('ipo-repository.update'), env).refused).toBe(false);
    expect(gateWrite(bad('some.new.door'), env).refused).toBe(false);
  });

  it('logs a refusal with door, source and codes, and the typed error carries them', () => {
    const env = envUpTo('WRITE_GATE_ENFORCE_MAIN_MERGE');
    const r = gateWrite({ ...bad('consolidation'), ipoId: 'ipo-1' }, env);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ door: 'consolidation', source: 'RHP', ipoId: 'ipo-1', codes: ['STATED_QUOTE_MISSING'] }), expect.stringContaining('[write-gate enforce]'));
    const err = new WriteGateRefusedError('consolidation', 'RHP', r.issues);
    expect(err.message).toContain('consolidation');
    expect(err.issues).toHaveLength(1);
  });

  it('an internal gate error in enforce mode lets the write through and is counted', () => {
    const env = envUpTo('WRITE_GATE_ENFORCE_MAIN_MERGE');
    const hostile = { door: 'consolidation', source: 'RHP', get fields(): Record<string, unknown> { throw new Error('boom'); } } as unknown as CandidateWrite;
    expect(gateWrite(hostile, env).refused).toBe(false);
    expect(getShadowGateErrorCount()).toBeGreaterThan(0);
  });
});

// E-W12-gate-log-fields: the counts alone never said which field or IPO would be refused. The shapes are the
// three document doors production counted on 23 Dec (run 51234828828), with IPO 'Anubhav Plast' values.
describe('every would-be refusal is logged by door, IPO, field and check', () => {
  const lines = () => vi.mocked(logger.info).mock.calls.filter((c) => c[1] === '[write-gate shadow] would refuse (log only, nothing blocked)').map((c) => c[0]);
  beforeEach(() => {
    resetShadowCounters();
    vi.mocked(logger.info).mockClear();
  });

  it('names the field and check for each refused column, with the IPO id and the door, and no value', () => {
    shadowGate({ door: 'ipo-repository.update:merge-document', source: 'DRHP', ipoId: 'ipo-1', fields: { faceValue: 10, lotSize: 1200, updatedAt: new Date() } });
    expect(lines()).toEqual([
      {
        door: 'ipo-repository.update:merge-document', source: 'DRHP', ipoId: 'ipo-1', company: null,
        refused: [{ field: 'faceValue', check: 'STATED_QUOTE_MISSING' }, { field: 'lotSize', check: 'STATED_QUOTE_MISSING' }],
      },
    ]);
    expect(JSON.stringify(lines())).not.toContain('1200');
  });

  it('names the company when the door has no id (whole-record upsert)', () => {
    shadowGate({ door: 'data-persister.upsertIPO:document', source: 'DRHP', fields: { companyName: 'Anubhav Plast Limited', faceValue: 10 }, onlyFields: ['faceValue'] });
    expect(lines()).toEqual([expect.objectContaining({ ipoId: null, company: 'Anubhav Plast Limited', refused: [{ field: 'faceValue', check: 'STATED_QUOTE_MISSING' }] })]);
  });

  it('logs nothing for a write that passes, and one line only for the same refusal repeated in a run', () => {
    shadowGate(good);
    const bad = { door: 'd', source: 'DRHP', ipoId: 'ipo-1', fields: { faceValue: 10 } };
    shadowGate(bad);
    shadowGate(bad);
    expect(lines()).toHaveLength(1);
    shadowGate({ ...bad, ipoId: 'ipo-2' });
    expect(lines()).toHaveLength(2);
    expect(getShadowCounters()['d|DRHP']).toMatchObject({ writes: 3, wouldRefuse: 3 });
  });

  it('splits a wide write so no line outgrows the log reading', () => {
    shadowGate({ door: 'ipo-repository.create', source: 'DRHP', fields: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`column${i}`, i])) });
    expect(lines().map((l) => (l as unknown as { refused: unknown[] }).refused.length)).toEqual([15, 15, 1]);
  });

  it('names a write with no source', () => {
    shadowGate({ ...good, source: '' });
    expect(lines()).toEqual([expect.objectContaining({ refused: [{ field: null, check: 'GATE_SOURCE_MISSING' }] })]);
  });

  it('stops listing after 1000 distinct refusals and says so once, while still counting', () => {
    for (let i = 0; i < 1002; i++) shadowGate({ door: 'd', source: 'DRHP', ipoId: `ipo-${i}`, fields: { faceValue: 10 } });
    expect(lines()).toHaveLength(1000);
    expect(vi.mocked(logger.info).mock.calls.filter((c) => c[1] === '[write-gate shadow] more refusals not listed (counts stay complete)')).toHaveLength(1);
    expect(getShadowCounters()['d|DRHP'].wouldRefuse).toBe(1002);
  });
});
