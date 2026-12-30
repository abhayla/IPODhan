import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { printsCinRegistration, dailyClearRefusal, type ForeignDocument } from '../../../src/services/foreign-document-repair.js';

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

describe('W11-01: an own advert whose CIN is badly read is still kept (real adverts)', () => {
  // The real adverts print their own CIN with an extra digit, so the CIN search cannot find it.
  const refusal = (fixture: string, companyName: string, cin: string) => {
    const { pages } = JSON.parse(readFileSync(new URL(`../../fixtures/price-band-ad/${fixture}.json`, import.meta.url), 'utf8'));
    const rows = [...(pages as Array<[number, string]>).map(([, text]) => ({ text })), { text: 'Another issuer CIN: U31909UP1972PLC003635' }];
    const db = { execute: async () => ({ rows }) } as unknown as Parameters<typeof dailyClearRefusal>[0];
    return dailyClearRefusal(db, { by: 'cin', documentId: 'd', sha256: null, ipo: { id: 'i', cin, companyName } } as ForeignDocument);
  };
  it.each([
    ['glass-wall-ocr-price-band-ad', 'Glass Wall Systems (India) Limited', 'U74999MH2010PLC207187'],
    ['veegaland-price-band-ad', 'Veegaland Developers Limited', 'U45201KL2007PLC021107'],
  ])('%s', async (fixture, name, cin) => expect(await refusal(fixture, name, cin)).toBe('the document also names this company'));

  it('a document that names another company only is still proven', async () =>
    expect(await refusal('glass-wall-ocr-price-band-ad', 'Kanohar Electricals Limited', 'U31909UP1972PLC009999')).toBeNull());
  it('a name too short to search for keeps the document', async () =>
    expect(await refusal('glass-wall-ocr-price-band-ad', 'Om Ltd', 'U31909UP1972PLC009999')).toBe('the company name is too short to search the document for'));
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
