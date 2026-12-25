/**
 * OD-341: the face value printed in a final filing (RHP or prospectus) ranks above the price band advertisement.
 * Real case: Paptech. The scanned advertisement read Rs 1; the RHP prints Rs 10 in its text layer; the page showed 1.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { upsertIPOMock } = vi.hoisted(() => ({ upsertIPOMock: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: upsertIPOMock }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  persistFilingExtraction,
  type FilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';
import { documentOrderForField, incomingDocumentOutranksStored } from '../../../src/config/field-priority-matrix';
import { decidePlanRowSupersession } from '../../../config/plan-supersession-rule.mjs';

const IPO_ID = 'a2a0f3c6-0f2e-4b9a-9f0c-1d2e3f4a5b6c';

function extraction(docType: 'RHP' | 'PRICE_BAND_AD', faceValue: number, sourceText: 'TEXT' | 'OCR'): FilingExtraction {
  const values: Record<string, unknown> = {
    ...(docType === 'RHP' ? { headline_source: 'PROSPECTUS_COVER' } : {}),
    face_value: faceValue,
  };
  const fields: FilingExtraction['fields'] = {};
  for (const [k, v] of Object.entries(values)) {
    fields[k] = { value: v, page: 1, check: { name: `${k}_check`, passed: true } };
  }
  return {
    doc_type: docType,
    source_doc: 'paptech.pdf',
    pages: 3,
    ocr_pages: sourceText === 'OCR' ? [1] : [],
    extraction_status: 'OK',
    unit: 'lakhs',
    fiscal_years: [2026, 2025, 2024],
    fields,
  };
}

function makeDeps(opts: { stored: number; priorDocType: string | null; rhpText?: string; receiptsThrow?: boolean }) {
  const detailsUpsert = vi.fn(async () => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'Paptech Limited',
        slug: 'paptech-ltd',
        segment: 'SME',
        offeringType: 'IPO',
        status: 'UPCOMING',
        listingExchanges: ['BSE'],
        faceValue: opts.stored,
      })),
    },
    financialStatements: { upsert: vi.fn(async (r: unknown) => r), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn(async (r: unknown) => r) },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn(async (r: unknown) => r) },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    fieldSources: {
      findByField: vi.fn(async () => ({
        source: opts.priorDocType ? 'DRHP' : 'BSE',
        dataLineage: opts.priorDocType ? { method: 'FILING_EXTRACTION', docType: opts.priorDocType } : null,
      })),
      trackFieldUpdate: vi.fn(async () => ({})),
    },
    ipoDetailsWriter: { upsert: detailsUpsert },
    ocrPrecedence: {
      textReceipts: vi.fn(async (_id: string, _table: string, field: string) => {
        if (opts.receiptsThrow) throw new Error('db down');
        return field === 'faceValue' && opts.rhpText
          ? [{ value: opts.rhpText, document: { id: 'rhp-1', docType: 'RHP', filingDate: null, sha256: null } }]
          : [];
      }),
      documentRef: vi.fn(async () => null),
      storedDetails: vi.fn(async () => ({ faceValue: opts.stored })),
    },
  } as unknown as FilingPersisterDeps;
  return { deps, detailsUpsert };
}

async function run(e: FilingExtraction, docType: 'RHP' | 'PRICE_BAND_AD', deps: FilingPersisterDeps) {
  await persistFilingExtraction(IPO_ID, e, { docType, apply: true }, deps);
}

const writtenIpos = () => (upsertIPOMock.mock.calls as unknown as Array<unknown[]>).map((c) => JSON.stringify(c));

describe('filing-persister: face value from the final filing (OD-341)', () => {
  beforeEach(() => upsertIPOMock.mockClear());

  for (const [label, priorDocType] of [
    ['an advertisement', 'PRICE_BAND_AD'],
    ['an exchange', null],
  ] as const) {
    it(`a text-read RHP face value replaces a wrong one set by ${label}`, async () => {
      const h = makeDeps({ stored: 1, priorDocType });
      await run(extraction('RHP', 10, 'TEXT'), 'RHP', h.deps);
      expect(writtenIpos().join()).toContain('"faceValue":10');
      expect(h.detailsUpsert.mock.calls.map((c) => JSON.stringify(c)).join()).toContain('"faceValue":"10"');
    });
  }

  it('an OCR-read RHP face value still does not replace the advertisement value', async () => {
    const h = makeDeps({ stored: 10, priorDocType: 'PRICE_BAND_AD' });
    await run(extraction('RHP', 1, 'OCR'), 'RHP', h.deps);
    expect(writtenIpos().join()).not.toContain('"faceValue"');
  });

  for (const sourceText of ['OCR', 'TEXT'] as const) {
    it(`a ${sourceText}-read advertisement never replaces the text-read RHP face value`, async () => {
      const h = makeDeps({ stored: 10, priorDocType: 'RHP', rhpText: '10' });
      await run(extraction('PRICE_BAND_AD', 1, sourceText), 'PRICE_BAND_AD', h.deps);
      expect(writtenIpos().join()).not.toContain('"faceValue"');
      expect(h.detailsUpsert.mock.calls.map((c) => JSON.stringify(c)).join()).not.toContain('"faceValue"');
    });
  }

  it('an advertisement that agrees with the RHP, or has no RHP read, still writes', async () => {
    const agree = makeDeps({ stored: 2, priorDocType: 'PRICE_BAND_AD', rhpText: '10.00' });
    await run(extraction('PRICE_BAND_AD', 10, 'TEXT'), 'PRICE_BAND_AD', agree.deps);
    expect(writtenIpos().join()).toContain('"faceValue":10');
    upsertIPOMock.mockClear();
    const noRhp = makeDeps({ stored: 2, priorDocType: 'PRICE_BAND_AD' });
    await run(extraction('PRICE_BAND_AD', 10, 'TEXT'), 'PRICE_BAND_AD', noRhp.deps);
    expect(writtenIpos().join()).toContain('"faceValue":10');
  });

  it('keeps the stored value when the RHP reads cannot be read back', async () => {
    const h = makeDeps({ stored: 10, priorDocType: 'RHP', receiptsThrow: true });
    await run(extraction('PRICE_BAND_AD', 1, 'TEXT'), 'PRICE_BAND_AD', h.deps);
    expect(writtenIpos().join()).not.toContain('"faceValue"');
  });

  it('the field order ranks the final filing above the advertisement', () => {
    expect(documentOrderForField('faceValue')).toBe('FINAL_FILING');
    expect(incomingDocumentOutranksStored('PRICE_BAND_AD', 'RHP', 'faceValue')).toBe(true);
    expect(incomingDocumentOutranksStored('RHP', 'PRICE_BAND_AD', 'faceValue')).toBe(false);
    expect(incomingDocumentOutranksStored('DRHP', 'PRICE_BAND_AD', 'faceValue')).toBe(true);
    expect(incomingDocumentOutranksStored('RHP', 'PROSPECTUS', 'faceValue', 'ipo_details')).toBe(true);
  });
});

describe('OD-341: plan supersession and the walk share the order', () => {
  const doc = (id: string, docType: string) => ({ id, docType, filingDate: '2026-09-01' });
  const opts = { family: ['PRICE_BAND_AD', 'RHP', 'PROSPECTUS', 'DRHP'], fixedPrice: false };

  for (const column of ['face_value', 'faceValue']) {
    it(`${column}: an advertisement never reopens a filing's row; a filing reopens the advertisement's`, () => {
      expect(decidePlanRowSupersession(doc('r', 'RHP'), doc('a', 'PRICE_BAND_AD'), { ...opts, column }).supersede).toBe(false);
      expect(decidePlanRowSupersession(doc('a', 'PRICE_BAND_AD'), doc('r', 'RHP'), { ...opts, column }).supersede).toBe(true);
      expect(decidePlanRowSupersession(doc('p', 'PROSPECTUS'), { ...doc('a', 'PRICE_BAND_AD'), filingDate: '2026-09-09' }, { ...opts, column, fixedPrice: true }).supersede).toBe(false);
    });
  }

  it('every other field keeps the old order', () => {
    expect(decidePlanRowSupersession(doc('r', 'RHP'), doc('a', 'PRICE_BAND_AD'), { ...opts, column: 'lot_size' }).supersede).toBe(true);
  });
});
