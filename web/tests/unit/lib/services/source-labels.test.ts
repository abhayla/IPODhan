import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADMIN_TYPED_SOURCE } from '@/lib/ipo-detail/admin-typed-source';
import { blockSources, calculatedWords, pageSourceMap, publicSourceCode, sourceWords, statementCellSources, statementsNote, valueSource, writerSource } from '@/lib/services/provenance-field-groups';

const read = new Date('2026-09-21T06:00:00Z');
const at = (source: string, documentType: string | null = null) => ({ chosenSource: source, chosenDocumentType: documentType, confirmedAt: read });

describe('sourceWords (D145): the label is read from the stored source', () => {
  it.each([
    ['DOC', 'RHP', 'From the offer document'],
    ['PRICE_BAND_AD', null, 'From the offer document'],
    ['DRHP', 'PROSPECTUS', 'From the offer document'],
    ['RHP', null, 'From the offer document'],
    ['DOC', 'DRHP', 'From the draft offer document'],
    ['NSE', null, 'From NSE'],
    ['BSE', null, 'From BSE'],
    ['CHITTORGARH', null, 'From public sources'],
    ['MONEYCONTROL', null, 'From public sources'],
  ])('%s %s -> %s', (source, type, words) => {
    expect(sourceWords(source, type)).toBe(words);
  });

  it.each([null, '', 'MULTIPLE', 'UNKNOWN', 'API_FALLBACK', 'DOC', 'DRHP'])('%s gives no claim of origin', (source) => {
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
    const map = { a: at('DOC', 'RHP'), b: at('RHP'), c: at('NSE'), d: at('DOC', 'DRHP') };
    expect(calculatedWords(map, ['a', 'd'])).toBe('Calculated by IPODhan');
    expect(calculatedWords(map, ['a', 'b'])).toBe('Calculated by IPODhan from the offer document');
    expect(calculatedWords(map, ['a', 'c'])).toBe('Calculated by IPODhan');
    expect(calculatedWords(map, ['a', 'missing'])).toBe('Calculated by IPODhan');
  });
});

describe('page inputs whose own mark is not proven claim no origin (10.1)', () => {
  const SHARES = 'ipo_valuation.total_shares_at_cap';
  const EPS = 'financial_statements.eps_diluted';
  // The field plan names the offer document for both, whatever the printed value's own mark says:
  // a Chittorgarh count beside an advert row, a Chittorgarh EPS cell, or a true document mark.
  const plan = {
    [SHARES]: at('DOC', 'PRICE_BAND_AD'),
    [EPS]: at('DOC', 'RHP'),
    'ipos.price_range_max': at('DOC', 'RHP'),
    'ipo_details.market_maker_shares': at('DOC', 'RHP'),
  };

  it('neither the share count nor the EPS carries a source, also through a field-plan entry', () => {
    const got = blockSources(pageSourceMap(plan), ['ipos.price_range_max', SHARES, EPS]);
    expect(got.line).toBe('From the offer document, read 21 Sep 2026. † Source not recorded');
    expect(got.marks).toEqual({ [SHARES]: '†', [EPS]: '†' });
  });

  it('a figure worked from either input claims no document, and the others keep their claim', () => {
    const map = pageSourceMap(plan);
    expect(calculatedWords(map, [SHARES, 'ipo_details.market_maker_shares'])).toBe('Calculated by IPODhan');
    expect(calculatedWords(map, ['ipos.price_range_max', EPS])).toBe('Calculated by IPODhan');
    expect(calculatedWords(map, ['ipos.price_range_max'])).toBe('Calculated by IPODhan from the offer document');
    expect(plan[SHARES]).toBeDefined();
  });

  it('the page takes its source map from there and adds no mark of its own for the two inputs', () => {
    const page = readFileSync(path.resolve(__dirname, '../../../../app/ipos/[slug]/page.tsx'), 'utf8');
    expect(page).toContain('const sourceMap = pageSourceMap(fieldProvenance);');
    expect(page).not.toMatch(/sourceMap\[[^\]]*\]\s*=[^=]/);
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

describe('a document writer is named only with its stored document type', () => {
  it.each([
    [{ docType: 'DRHP' }, 'From the draft offer document'],
    [{ docType: 'RHP' }, 'From the offer document'],
    [{}, null],
    [null, null],
  ])('DRHP writer %j -> %s', (lineage, words) => {
    const v = writerSource('DRHP', lineage);
    expect(sourceWords(v.chosenSource, v.chosenDocumentType)).toBe(words);
  });
});

describe('plan and writer', () => {
  const writer = writerSource('DRHP', { docType: 'DRHP' });
  it('names the writer, with no date, when the plan chose another source', () => {
    expect(valueSource(writer, at('NSE'))).toEqual({ ...writer, confirmedAt: null });
  });
  it('keeps the plan read date when both are the same document family', () => {
    expect(valueSource(writerSource('DRHP', { docType: 'RHP' }), at('DOC', 'RHP'))).toEqual(at('DOC', 'RHP'));
  });
  it('uses the plan type when the writer stored none', () => {
    expect(valueSource(writerSource('DRHP', {}), at('DOC', 'DRHP'))?.chosenDocumentType).toBe('DRHP');
  });
});

describe('statement cells', () => {
  const sources = [
    { rowKey: '', fieldName: 'rows', source: 'DRHP', dataLineage: { docType: 'DRHP' } },
    { rowKey: '2026:CONSOLIDATED', fieldName: 'ebitda', source: 'CHITTORGARH', dataLineage: {} },
  ];
  const row = { fiscalYear: 2026, basis: 'CONSOLIDATED' };
  it('reads a cell mark first, else the table mark', () => {
    const map = statementCellSources(sources, [row], ['pat', 'ebitda']);
    const got = blockSources(map, Object.keys(map));
    expect(got.line).toBe('From the draft offer document. † From public sources');
    expect(got.marks).toEqual({ '2026:CONSOLIDATED|ebitda': '†' });
  });
  it('the card note says what the table mark says, and no origin without one', () => {
    expect(statementsNote(sources)).toBe('From the draft offer document; some figures are from public sources');
    expect(statementsNote(sources.slice(1))).toBe('Some figures are from public sources');
    expect(statementsNote([])).toBeNull();
  });
});
