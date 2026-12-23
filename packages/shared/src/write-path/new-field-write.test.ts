import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../logger';
import { NEW_FIELD_ENFORCE_FLAG, gateNewFieldWrite } from './new-field-write';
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

describe('SME objects taken as net of the market maker are counted at both gates', () => {
  beforeEach(() => resetShadowCounters());
  const objectives = [{ sno: 1, description: 'Working capital', amount: 50 }];
  const code = 'objectives:OBJECTS_FRESH_TAKEN_AS_NET_OF_MARKET_MAKER';

  it('counts it and refuses nothing', () => {
    const r = gateNewFieldWrite({ door: 't', source: 'RHP', ipoId: 'ofs1', values: { objectives }, context: { segment: 'SME', issueSizeInr: 500_000_000, freshIssueInr: 475_000_000 }, env: ON });
    expect(r.refused).toEqual([]);
    expect(getShadowCounters()['t|RHP'].contractByField).toEqual({ [code]: 1 });
  });

  it('counts it at the column gate too', () => {
    const r = gateWrite({ door: 'ipo-repository.update:fill', source: 'CHITTORGARH', ipoId: 'ofs2', fields: { objectives, segment: 'SME', issueSize: '500000000', freshIssue: '475000000' } }, ON);
    expect(r.newFieldRefused).toBeUndefined();
    expect(getShadowCounters()['ipo-repository.update:fill|CHITTORGARH'].contractByField).toEqual({ [code]: 1 });
  });
});
