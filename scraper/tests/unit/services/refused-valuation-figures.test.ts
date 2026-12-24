/**
 * E-refused-valuation-keeps-stored and G11-W6/W7: every reader field that fills an `ipo_valuation` column is
 * refused together with that column, reaches the stored-value clear, and leaves no receipt.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/services/data-persister.js', () => ({
  upsertIPO: vi.fn(async () => 'ipo-id'),
  recordDocumentSourceHints: vi.fn(async () => undefined),
}));
vi.mock('../../../src/utils/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
const clear = vi.hoisted(() => vi.fn(async () => ({ cleared: [], kept: [] })));
vi.mock('../../../src/services/refused-valuation-clear.js', () => ({ clearRefusedValuation: clear }));

import { targetsOf } from '../../../src/services/document-refusals.js';
import { persistFilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister.js';

const VALUATION_FIELDS: Record<string, string[]> = {
  price_band_floor: ['priceFloor'],
  price_band_cap: ['priceCap'],
  shares_at_floor: ['sharesAtFloor', 'freshSharesAtFloor'],
  shares_at_cap: ['sharesAtCap', 'freshSharesAtCap'],
  ofs_shares: ['ofsShares'],
  total_offer_shares_at_floor: ['totalSharesAtFloor'],
  total_offer_shares_at_cap: ['totalSharesAtCap'],
  market_cap_at_floor: ['mcapAtFloor'],
  market_cap_at_cap: ['mcapAtCap'],
  pe_at_floor: ['peAtFloor'],
  pe_at_cap: ['peAtCap'],
  weighted_average_ronw: ['ronwWeighted3y'],
  floor_multiple_of_face: ['faceValueMultipleFloor'],
  cap_multiple_of_face: ['faceValueMultipleCap'],
};

const refusedByReader = (value: unknown, check = 'band') => ({ value: null, state: 'REFUSED', refused_value: value, check: { name: check, passed: false, detail: 'no' } });

async function persist(fields: Record<string, unknown>, docType: 'RHP' | 'DRHP' = 'RHP') {
  const deps = {
    ipoRepository: { findById: vi.fn(async () => ({ id: 'ipo-id', companyName: 'Testco', status: 'UPCOMING', segment: 'MAINBOARD' })) },
    financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn(), removeDraftDocumentRows: vi.fn() },
    financialData: { upsert: vi.fn() },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: vi.fn() },
    rereadAnswerDb: { execute: vi.fn(async () => ({ rows: [] })), transaction: vi.fn(async () => undefined) },
  } as unknown as FilingPersisterDeps;
  const extraction = { unit: 'MILLION', fiscal_years: [], extraction_status: 'OK', fields };
  return persistFilingExtraction('ipo-id', extraction as never, { docType, apply: true, documentId: 'this-doc' }, deps);
}

const listed = (s: Awaited<ReturnType<typeof persist>>) => (s.refused_receipts ?? []).map((k) => `${k.tableName}.${k.fieldName}|${k.rowKey}`);
const sent = () => (clear.mock.calls as unknown as Array<[unknown, { refused: Array<{ column: string; value: unknown }> }]>)[0]?.[1].refused ?? [];

beforeEach(() => clear.mockClear());

describe('every ipo_valuation figure is refused with its reader field', () => {
  it.each(Object.entries(VALUATION_FIELDS))('%s', async (field, columns) => {
    expect(targetsOf(field).filter((t) => t.tableName === 'ipo_valuation').map((t) => t.fieldName)).toEqual(columns);
    const s = await persist({ [field]: refusedByReader(12) });
    expect(sent().map((r) => r.column)).toEqual(columns);
    for (const column of columns) expect(listed(s)).toContain(`ipo_valuation.${column}|null`);
  });

  it('a refused market cap is compared in rupees, the unit its column holds', async () => {
    await persist({ market_cap_at_cap: refusedByReader(4500) });
    expect(sent()).toEqual([{ column: 'mcapAtCap', value: 4_500_000_000 }]);
  });

  it('a document with an ambiguous OCR number clears nothing', async () => {
    await persist({ pe_at_cap: refusedByReader(99), lot_size: { value: null, state: 'MISSED', check: { detail: 'ocr_ambiguous_thousands_separator' } } });
    expect(sent()).toEqual([]);
  });
});

describe('G11-W6 and W7: which receipts a read gives up', () => {
  it('a field stated as not printed is listed from the read itself, with no clear before it', async () => {
    const s = await persist({ pe_at_cap: { value: null, state: 'STATED_NOT_PRINTED', check: { passed: true, detail: 'not_ascertainable_loss' } } });
    expect(listed(s)).toContain('ipo_valuation.peAtCap|null');
  });

  it('a value under the OCR confidence floor keeps its earlier receipt', async () => {
    const s = await persist({ cin: { value: 'U12345MH2000PLC123456', state: 'LOW_CONFIDENCE_OCR', check: { name: 'ocr_confidence_floor', passed: false } } });
    expect(listed(s)).not.toContain('ipos.cin|');
  });
});
