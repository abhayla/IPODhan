/**
 * OD-363 (row E-officer-monomark-wrong): a contact the final filing (RHP, prospectus) printed stays; a price band
 * advert or a draft only fills a blank. Under the order before this rule an advert read after the RHP replaced the
 * RHP's compliance officer (Monomark), and no saved contact value said which page it came from.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  persistFilingExtraction,
  type FilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';
import { incomingDocumentOutranksStored } from '../../../src/config/field-priority-matrix';
import { decidePlanRowSupersession } from '../../../config/plan-supersession-rule.mjs';

vi.mock('../../../src/repositories/ipo-repository-adapter', () => ({ upsertIPO: vi.fn(async () => ({})) }));

const IPO_ID = 'a2a0f3c6-0f2e-4b9a-9f0c-1d2e3f4a5b6c';
const CONTACTS = [
  ['ipo_details', 'complianceOfficer'],
  ['ipo_details', 'complianceOfficerPhone'],
  ['ipo_details', 'complianceOfficerEmail'],
  ['ipo_intermediaries', 'phone'],
  ['ipo_intermediaries', 'email'],
  ['ipo_intermediaries', 'contactPerson'],
  ['ipo_intermediaries', 'grievanceEmail'],
  ['ipo_intermediaries', 'sebiRegNo'],
  ['registrars', 'phone'],
  ['registrars', 'email'],
] as const;

const read = (v: unknown, page: number) => ({ value: v, page, check: { name: 'c', passed: true } });

function extraction(docType: string): FilingExtraction {
  return {
    doc_type: docType,
    source_doc: 'monomark.pdf',
    pages: 90,
    ocr_pages: [],
    extraction_status: 'OK',
    unit: 'lakhs',
    fiscal_years: [2026, 2025, 2024],
    fields: {
      registrar_name: read('Cameo Corporate Services Limited', 0),
      registrar_phone: read('+91 44 2846 0390', 66),
      registrar_email: read('investor@cameoindia.com', 66),
      compliance_officer: read('Payal Jalt', 2),
      compliance_officer_phone: read('+91 22 1111 1111', 2),
    },
  };
}

const receipt = (tableName: string, rowKey: string, fieldName: string, value: string) => ({
  tableName,
  rowKey,
  fieldName,
  value,
  document: { documentId: 'rhp', docType: 'RHP', filingDate: null },
});

function makeDeps(receipts: ReturnType<typeof receipt>[]) {
  const detailsUpsert = vi.fn(async () => undefined);
  const replaceForIpo = vi.fn(async () => []);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'Monomark Limited',
        slug: 'monomark-ltd',
        segment: 'SME',
        offeringType: 'IPO',
        status: 'UPCOMING',
        listingExchanges: ['NSE'],
        registrar: 'Cameo Corporate Services Limited',
      })),
    },
    financialStatements: { upsert: vi.fn(async (r: unknown) => r), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn(async (r: unknown) => r) },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo, fillRegistrarContact: vi.fn(async () => undefined) },
    brlmTrackRecord: { upsert: vi.fn(async (r: unknown) => r) },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn(async () => ({})) },
    ipoDetailsWriter: { upsert: detailsUpsert },
    ocrPrecedence: {
      tableReceipts: vi.fn(async (_id: string, table: string) => receipts.filter((r) => r.tableName === table)),
      textReceipts: vi.fn(async () => []),
      documentRef: vi.fn(async () => null),
      storedDetails: vi.fn(async () => ({})),
    },
  } as unknown as FilingPersisterDeps;
  return { deps, detailsUpsert, replaceForIpo };
}

const written = (upsert: ReturnType<typeof vi.fn>) =>
  Object.assign({}, ...upsert.mock.calls.map((c) => c[1] as Record<string, unknown>));

describe('contact values follow the final filing (OD-363)', () => {
  it.each(CONTACTS)('%s.%s: RHP and prospectus beat the advert, the advert beats the draft', (table, column) => {
    expect(incomingDocumentOutranksStored('RHP', 'PRICE_BAND_AD', column, table)).toBe(false);
    expect(incomingDocumentOutranksStored('PRICE_BAND_AD', 'RHP', column, table)).toBe(true);
    expect(incomingDocumentOutranksStored('PROSPECTUS', 'PRICE_BAND_AD', column, table)).toBe(false);
    expect(incomingDocumentOutranksStored('PRICE_BAND_AD', 'DRHP', column, table)).toBe(false);
  });

  it('an advert read does not reopen a compliance officer the RHP answered', () => {
    const verdict = decidePlanRowSupersession(
      { id: 'rhp', docType: 'RHP', filingDate: '2026-12-10' },
      { id: 'ad', docType: 'PRICE_BAND_AD', filingDate: '2026-12-18' },
      { family: ['RHP', 'PRICE_BAND_AD'], fixedPrice: false, column: 'compliance_officer' }
    );
    expect(verdict.supersede).toBe(false);
  });

  it('an advert read after the RHP leaves the RHP officer', async () => {
    const h = makeDeps([
      receipt('ipo_details', '', 'complianceOfficer', 'Stuti Taneja'),
      receipt('ipo_details', '', 'complianceOfficerPhone', '+91 22 4918 0000'),
    ]);
    await persistFilingExtraction(IPO_ID, extraction('PRICE_BAND_AD'), { docType: 'PRICE_BAND_AD', documentId: 'ad', apply: true }, h.deps);
    expect(written(h.detailsUpsert)).not.toHaveProperty('complianceOfficer');
    expect(written(h.detailsUpsert)).not.toHaveProperty('complianceOfficerPhone');
  });

  it('every saved contact value records its page', async () => {
    const h = makeDeps([]);
    const summary = await persistFilingExtraction(IPO_ID, extraction('RHP'), { docType: 'RHP', documentId: 'rhp', apply: true }, h.deps);
    const page = (t: string, f: string) => summary.receipt_fields?.find((r) => r.tableName === t && r.fieldName === f)?.page;
    expect(page('ipo_intermediaries', 'phone')).toBe(66);
    expect(page('ipo_intermediaries', 'email')).toBe(66);
    expect(page('ipo_details', 'complianceOfficer')).toBe(2);
    expect(page('ipo_details', 'complianceOfficerPhone')).toBe(2);
  });
});
