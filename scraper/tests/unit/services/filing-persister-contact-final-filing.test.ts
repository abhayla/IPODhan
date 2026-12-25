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

function makeDeps(receipts: ReturnType<typeof receipt>[], stored: Array<Record<string, unknown>> = []) {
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
    intermediaries: {
      replaceForIpo,
      fillRegistrarContact: vi.fn(async () => undefined),
      listByIpoAndRole: vi.fn(async (_id: string, role: string) => stored.filter((r) => r.role === role)),
    },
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
    expect(page('ipo_intermediaries', 'phone')).toBe(67);
    expect(page('ipo_intermediaries', 'email')).toBe(67);
    expect(page('ipo_details', 'complianceOfficer')).toBe(3);
    expect(page('ipo_details', 'complianceOfficerPhone')).toBe(3);
  });

  it.each(['complianceOfficer', 'complianceOfficerPhone', 'complianceOfficerEmail'])(
    'the RHP replaces the %s an earlier advert stored',
    async (column) => {
      const h = makeDeps([]);
      (h.deps.fieldSources.findByField as ReturnType<typeof vi.fn>).mockImplementation(async () => ({
        source: 'DRHP',
        dataLineage: { docType: 'PRICE_BAND_AD', documentId: 'ad' },
      }));
      const rhp = extraction('RHP');
      rhp.fields.compliance_officer_email = read('cs@monomark.co.in', 2);
      await persistFilingExtraction(IPO_ID, rhp, { docType: 'RHP', documentId: 'rhp', apply: true }, h.deps);
      expect(written(h.detailsUpsert)).toHaveProperty(column);
    }
  );

  it.each([
    ['prints no registrar contact', {}],
    ['prints a different number', { registrar_phone: read('+91 44 0000 0000', 1) }],
  ])('an advert that %s still writes its other rows and leaves the RHP contact', async (_label, registrar) => {
    const h = makeDeps([
      receipt('ipo_intermediaries', 'REGISTRAR:cameo corporate services', 'phone', '+91 44 2846 0390'),
      receipt('ipo_intermediaries', 'REGISTRAR:cameo corporate services', 'email', 'investor@cameoindia.com'),
    ], [{ role: 'REGISTRAR', name: 'Cameo Corporate Services Limited', normalizedName: 'cameo corporate services', phone: '+91 44 2846 0390', email: 'investor@cameoindia.com' }]);
    const ad = extraction('PRICE_BAND_AD');
    delete ad.fields.registrar_phone;
    delete ad.fields.registrar_email;
    Object.assign(ad.fields, registrar, { issue_banks: read([{ name: 'HDFC Bank Limited', role: 'SPONSOR_BANK' }], 1) });
    await persistFilingExtraction(IPO_ID, ad, { docType: 'PRICE_BAND_AD', documentId: 'ad', apply: true }, h.deps);
    const rows = (h.replaceForIpo.mock.calls[0]?.[1] ?? []) as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.role)).toContain('SPONSOR_BANK');
    expect(rows.find((r) => r.role === 'REGISTRAR')).toMatchObject({ phone: '+91 44 2846 0390', email: 'investor@cameoindia.com' });
  });

  it('an advert that prints no lead manager number still writes its banks and keeps the RHP number', async () => {
    const h = makeDeps([receipt('ipo_intermediaries', 'BRLM:holani consultants', 'sebiRegNo', 'INM000012345')], [
      { role: 'BRLM', name: 'Holani Consultants Private Limited', normalizedName: 'holani consultants', sebiRegNo: 'INM000012345' },
    ]);
    (h.deps.ipoRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: IPO_ID, companyName: 'Monomark Limited', slug: 'monomark-ltd', segment: 'SME', offeringType: 'IPO',
      status: 'UPCOMING', listingExchanges: ['NSE'], leadManagers: ['Holani Consultants Private Limited'],
    });
    const ad = extraction('PRICE_BAND_AD');
    Object.assign(ad.fields, {
      lead_managers: read(['Holani Consultants Private Limited'], 1),
      issue_banks: read([{ name: 'HDFC Bank Limited', role: 'SPONSOR_BANK' }], 1),
    });
    await persistFilingExtraction(IPO_ID, ad, { docType: 'PRICE_BAND_AD', documentId: 'ad', apply: true }, h.deps);
    const rows = (h.replaceForIpo.mock.calls[0]?.[1] ?? []) as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.role)).toContain('SPONSOR_BANK');
    expect(rows.find((r) => r.role === 'BRLM')).toMatchObject({ sebiRegNo: 'INM000012345' });
  });

  it.each([
    ['with a phone', { registrar_phone: read('+91 44 0000 0000', 1) }],
    ['without a phone', {}],
  ])('an advert that spells the registrar differently, %s, keeps the RHP number', async (_label, registrar) => {
    const h = makeDeps([receipt('ipo_intermediaries', 'REGISTRAR:big share services', 'phone', '+91 22 6263 8200')], [
      { role: 'REGISTRAR', name: 'Big Share Services Private Limited', normalizedName: 'big share services', phone: '+91 22 6263 8200' },
    ]);
    (h.deps.ipoRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: IPO_ID, companyName: 'Monomark Limited', slug: 'monomark-ltd', segment: 'SME', offeringType: 'IPO',
      status: 'UPCOMING', listingExchanges: ['NSE'], registrar: 'Bigshare Services Private Limited',
    });
    const ad = extraction('PRICE_BAND_AD');
    delete ad.fields.registrar_phone;
    Object.assign(ad.fields, { registrar_name: read('Bigshare Services Private Limited', 0), ...registrar });
    Object.assign(ad.fields, { issue_banks: read([{ name: 'HDFC Bank Limited', role: 'SPONSOR_BANK' }], 1) });
    await persistFilingExtraction(IPO_ID, ad, { docType: 'PRICE_BAND_AD', documentId: 'ad', apply: true }, h.deps);
    const rows = (h.replaceForIpo.mock.calls[0]?.[1] ?? []) as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.role)).toContain('SPONSOR_BANK');
    expect(rows.find((r) => r.role === 'REGISTRAR')).toMatchObject({ phone: '+91 22 6263 8200' });
  });

  it.each([
    ['prints no phone', 'REGISTRAR', {}],
    ['prints a different phone', 'REGISTRAR', { registrar_phone: read('022-0000 0000', 1) }],
    ['lists the lead manager', 'BRLM', {}],
  ])('an advert that %s keeps the leading zero of the stored %s number', async (_label, role, extra) => {
    const name = role === 'BRLM' ? 'Holani Consultants Private Limited' : 'Cameo Corporate Services Limited';
    const key = role === 'BRLM' ? 'holani consultants' : 'cameo corporate services';
    // The receipt holds a digits-only value as a number string, so its leading zero is gone.
    const h = makeDeps([receipt('ipo_intermediaries', `${role}:${key}`, 'phone', '2262638200')], [
      { role, name, normalizedName: key, phone: '02262638200' },
    ]);
    (h.deps.ipoRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: IPO_ID, companyName: 'Monomark Limited', slug: 'monomark-ltd', segment: 'SME', offeringType: 'IPO',
      status: 'UPCOMING', listingExchanges: ['NSE'], registrar: 'Cameo Corporate Services Limited',
      leadManagers: ['Holani Consultants Private Limited'],
    });
    const ad = extraction('PRICE_BAND_AD');
    delete ad.fields.registrar_phone;
    Object.assign(ad.fields, extra, { lead_managers: read(['Holani Consultants Private Limited'], 1) });
    await persistFilingExtraction(IPO_ID, ad, { docType: 'PRICE_BAND_AD', documentId: 'ad', apply: true }, h.deps);
    const rows = (h.replaceForIpo.mock.calls[0]?.[1] ?? []) as Array<Record<string, unknown>>;
    expect(rows.find((r) => r.role === role)).toMatchObject({ phone: '02262638200' });
  });
});
