/** OD-302: the reading receipt remembers which field switches were on, so switching one on asks for a re-read. */
import { describe, it, expect } from 'vitest';
import { switchesReadWith, readCoversSwitches } from '../../../src/services/document-read-switches';

const staging = { DEPLOY_SLOT: 'staging' };

describe('switchesReadWith', () => {
  it('names the switches that reach this document type, sorted', () => {
    const rhp = switchesReadWith('RHP', staging).split(',');
    expect(rhp).toContain('ENABLE_DOC_ABOUT');
    expect(rhp).not.toContain('ENABLE_DOC_LM_COMBINED_RECORD');
    expect(rhp).not.toContain('ENABLE_DOC_EMPLOYEE_DISCOUNT');
    expect(rhp).toEqual([...rhp].sort());
    expect(switchesReadWith('PRICE_BAND_AD', staging)).toBe('ENABLE_DOC_LM_COMBINED_RECORD');
    expect(switchesReadWith('CORRIGENDUM', staging)).toBe('');
    // OD-318, OD-319, OD-322: the reader switches proven for production.
    expect(switchesReadWith('RHP', { DEPLOY_SLOT: 'prod' })).toBe(
      'ENABLE_DOC_ABOUT,ENABLE_DOC_ISSUE_SIZE_SHARES,ENABLE_DOC_OBJECTS_QUOTED,ENABLE_DOC_RESERVATION,ENABLE_DOC_SELLING_SHAREHOLDERS,ENABLE_DOC_SHARE_COUNTS,ENABLE_DOC_STRENGTHS',
    );
  });
  it('never asks for a draft to be read again for share counts or sellers, which a draft does not write', () => {
    const got = switchesReadWith('DRHP', { DEPLOY_SLOT: 'prod' });
    expect(got).toBe('ENABLE_DOC_ABOUT,ENABLE_DOC_OBJECTS_QUOTED,ENABLE_DOC_RESERVATION,ENABLE_DOC_STRENGTHS');
  });
});

describe('readCoversSwitches', () => {
  it('is false for a read made before a switch was on, including a receipt with no list', () => {
    expect(readCoversSwitches(null, 'RHP', staging)).toBe(false);
    expect(readCoversSwitches('ENABLE_DOC_ABOUT', 'RHP', staging)).toBe(false);
  });
  it('is true when every switch on now was on at the read, or none is on', () => {
    expect(readCoversSwitches(switchesReadWith('RHP', staging), 'RHP', staging)).toBe(true);
    expect(readCoversSwitches(null, 'RHP', { DEPLOY_SLOT: 'qa' })).toBe(true);
    expect(readCoversSwitches(null, 'RHP', { DEPLOY_SLOT: 'prod' })).toBe(false);
    expect(readCoversSwitches('ENABLE_DOC_ABOUT,ENABLE_DOC_STRENGTHS', 'RHP', { ENABLE_DOC_ABOUT: 'true' })).toBe(true);
  });
});
