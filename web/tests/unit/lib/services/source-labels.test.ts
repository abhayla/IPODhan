import { describe, expect, it } from 'vitest';
import { ADMIN_TYPED_SOURCE } from '@/lib/ipo-detail/admin-typed-source';
import { blockSources, calculatedWords, publicSourceCode, sourceWords } from '@/lib/services/provenance-field-groups';

const read = new Date('2026-09-21T06:00:00Z');
const at = (source: string, documentType: string | null = null) => ({ chosenSource: source, chosenDocumentType: documentType, confirmedAt: read });

describe('sourceWords (D145): the label is read from the stored source', () => {
  it.each([
    ['DOC', null, 'From the offer document'],
    ['RHP', null, 'From the offer document'],
    ['DOC', 'DRHP', 'From the draft offer document'],
    ['NSE', null, 'From NSE'],
    ['BSE', null, 'From BSE'],
    ['CHITTORGARH', null, 'From public sources'],
    ['MONEYCONTROL', null, 'From public sources'],
  ])('%s %s -> %s', (source, type, words) => {
    expect(sourceWords(source, type)).toBe(words);
  });

  it.each([null, '', 'MULTIPLE', 'UNKNOWN', 'API_FALLBACK'])('%s gives no claim of origin', (source) => {
    expect(sourceWords(source, null)).toBeNull();
  });
});

describe('blockSources: one line per block, a mark only where a value differs', () => {
  it('names the one source and its read date, with no marks', () => {
    const got = blockSources({ a: at('CHITTORGARH'), b: at('CHITTORGARH') }, ['a', 'b']);
    expect(got.line).toBe('From public sources, read 21 Sep 2026');
    expect(got.marks).toEqual({});
  });

  it('marks the value that differs in a mixed block', () => {
    const got = blockSources({ a: at('NSE'), b: at('NSE'), c: at('CHITTORGARH') }, ['a', 'b', 'c']);
    expect(got.line).toBe('From NSE, read 21 Sep 2026. † From public sources, read 21 Sep 2026');
    expect(got.marks).toEqual({ c: '†' });
  });

  it('never lets the block line speak for a value with no stored source', () => {
    const got = blockSources({ a: at('BSE') }, ['a', 'b']);
    expect(got.line).toBe('From BSE, read 21 Sep 2026. † Source not recorded');
    expect(got.marks).toEqual({ b: '†' });
  });

  it('has no line for an empty block or when no value has a known source', () => {
    expect(blockSources({ a: at('NSE') }, []).line).toBeNull();
    expect(blockSources({}, ['a']).line).toBeNull();
    expect(blockSources({ a: at('UNKNOWN') }, ['a']).line).toBeNull();
  });

  it('keeps the admin line wording of OD-109', () => {
    expect(blockSources({ a: at(ADMIN_TYPED_SOURCE) }, ['a']).line).toMatch(/^Checked by the IPODhan team/);
  });
});

describe('calculated values (10.2)', () => {
  it('names the offer document only when every input came from it', () => {
    const map = { a: at('DOC'), b: at('RHP'), c: at('NSE') };
    expect(calculatedWords(map, ['a', 'b'])).toBe('Calculated by IPODhan from the offer document');
    expect(calculatedWords(map, ['a', 'c'])).toBe('Calculated by IPODhan');
    expect(calculatedWords(map, ['a', 'missing'])).toBe('Calculated by IPODhan');
  });
});

describe('publicSourceCode: the public API names no third-party site', () => {
  it('replaces third-party codes and keeps the official ones', () => {
    expect(publicSourceCode('CHITTORGARH')).toBe('PUBLIC_SOURCES');
    expect(publicSourceCode('MONEYCONTROL')).toBe('PUBLIC_SOURCES');
    expect(publicSourceCode('DRHP')).toBe('DRHP');
    expect(publicSourceCode(null)).toBeNull();
  });
});
