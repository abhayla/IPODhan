import { describe, it, expect, afterEach, vi } from 'vitest';
import { printsCinRegistration } from '../../../src/services/foreign-document-repair.js';

const OWN = 'U31909UP1972PLC003635';

describe('W11-01: is this IPO\'s own CIN printed in the document', () => {
  it.each([
    ['as stored', `CIN: ${OWN}`],
    ['lower case, broken over lines', 'cin u31909 up1972\nplc 003635'],
    ['listed now, another industry code', 'L27100UP1972PLC003635'],
    ['OCR O for 0 and l for 1', 'U3l9O9UPl972PLCOO3635'],
  ])('%s', (_name, text) => expect(printsCinRegistration(text, OWN)).toBe(true));

  it('another company only: not printed', () => expect(printsCinRegistration('CIN U74999MH2010PLC207187', OWN)).toBe(false));
  it('no stored CIN: proves nothing', () => expect(printsCinRegistration(`CIN ${OWN}`, null)).toBe(false));
});

describe('ENABLE_FOREIGN_DOCUMENT_CLEAR default', () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each([
    ['staging', true],
    ['prod', false],
  ])('on %s slot, unset', async (slot, on) => {
    vi.stubEnv('DEPLOY_SLOT', slot);
    vi.resetModules();
    const { FEATURE_FLAGS } = await import('../../../src/config/feature-flags.js');
    expect(FEATURE_FLAGS.ENABLE_FOREIGN_DOCUMENT_CLEAR).toBe(on);
  });
});
