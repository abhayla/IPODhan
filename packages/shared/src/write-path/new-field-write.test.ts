import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../logger';
import { NEW_FIELD_ENFORCE_FLAG, gateNewFieldRows, gateNewFieldWrite } from './new-field-write';
import { gateWrite, getShadowCounters, resetShadowCounters } from './write-gate';

const ON = { [NEW_FIELD_ENFORCE_FLAG]: 'enforce' };
const bad = { door: 'test.door', source: 'CHITTORGARH', ipoId: 'i1', values: { companyWebsite: 'http://example.com', employeeDiscount: '10', companyName: 'Acme' }, context: { priceMin: 100 } };

describe('gateNewFieldWrite', () => {
  beforeEach(() => resetShadowCounters());

  it('switch off: nothing is refused, the finding is counted per field', () => {
    const r = gateNewFieldWrite({ ...bad, env: {} });
    expect(r.refused).toEqual([]);
    expect(r.findings.map((f) => f.field)).toEqual(['companyWebsite']);
    expect(getShadowCounters()['test.door|CHITTORGARH'].contractByField).toEqual({ 'company_website:NOT_HTTPS_URL': 1 });
  });

  it('switch on: only the bad field is refused', () => {
    expect(gateNewFieldWrite({ ...bad, env: ON }).refused).toEqual(['companyWebsite']);
  });

  it('a value other than "enforce" leaves the switch off', () => {
    expect(gateNewFieldWrite({ ...bad, env: { [NEW_FIELD_ENFORCE_FLAG]: 'true' } }).refused).toEqual([]);
  });

  it('accepts database shapes: numeric strings and Date objects', () => {
    const r = gateNewFieldWrite({
      door: 't', source: 'NSE', env: ON,
      values: { employeeDiscount: '69.00', sharesPreIssue: '1000', initiationOfRefundsDate: new Date('2026-12-10T00:00:00Z'), companyAddress: null, companyPhone: '' },
      context: { closeDate: '2026-12-08', listingDate: '2026-12-12', priceMin: 700 },
    });
    expect(r.findings).toEqual([]);
  });

  it('runs the date-order write check', () => {
    const r = gateNewFieldWrite({ door: 't', source: 'NSE', env: ON, values: { creditOfSharesDate: '2026-12-07' }, context: { closeDate: '2026-12-08' } });
    expect(r.refused).toEqual(['creditOfSharesDate']);
  });
});

describe('gateWrite new-field refusals', () => {
  beforeEach(() => resetShadowCounters());
  const write = { door: 'ipo-repository.update:fill', source: 'CHITTORGARH', ipoId: 'i1', fields: { companyWebsite: 'https://www.chittorgarh.com/x', companyName: 'Acme' } };

  it('switch off: names nothing', () => {
    expect(gateWrite(write, {}).newFieldRefused).toBeUndefined();
  });

  it('switch on: names the bad ipos column, without refusing the whole write', () => {
    const r = gateWrite(write, ON);
    expect(r.newFieldRefused).toEqual(['companyWebsite']);
    expect(r.refused).toBe(false);
  });
});

describe('W5: the column gate warns once per finding, not once per write', () => {
  it('repeats of one bad value are logged once', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
    const write = { door: 'ipo-repository.update:fill', source: 'CHITTORGARH', ipoId: 'w5-ipo', fields: { companyWebsite: 'https://www.chittorgarh.com/x' } };
    gateWrite(write, {});
    gateWrite(write, {});
    expect(warn.mock.calls.filter((c) => c[1] === '[new-field gate] value fails its check')).toHaveLength(1);
    warn.mockRestore();
  });
});

describe('W3: one bad row does not cost the whole list', () => {
  const inv = (name: string, percentOfIssue = 1) => ({ name, type: 'Mutual Fund', shares: 10, amount: 1, percentOfIssue });
  const gate = (rows: unknown[], env: Record<string, string> = ON) => gateNewFieldRows({ door: 'anchor-persister', source: 'ANCHOR_ALLOCATION_REPORT', ipoId: 'w3', doorKey: 'anchorInvestors', rows, env });

  it('leaves out only the bad row', () => {
    const r = gate([inv('Alpha Fund'), inv('A'), inv('Beta Fund')]);
    expect(r.refusedReason).toBeNull();
    expect(r.rows.map((x) => (x as { name: string }).name)).toEqual(['Alpha Fund', 'Beta Fund']);
    expect(r.dropped).toEqual([inv('A')]);
  });

  it('switch off: every row is kept', () => {
    expect(gate([inv('A')], {}).rows).toHaveLength(1);
  });

  it('a whole-list failure still refuses the whole list, bad rows included in the sum', () => {
    expect(gate([inv('Alpha Fund', 60), inv('Beta Fund', 41)]).refusedReason).toContain('percentages sum to');
    expect(gate([inv('Alpha Fund', 60), inv('A', 41)]).refusedReason).toContain('percentages sum to');
    expect(gate([inv('A')]).refusedReason).not.toBeNull();
  });
});
