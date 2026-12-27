/**
 * OD-391: a scanned (OCR or mixed) reading never replaces a compliance contact a text page gave.
 *
 * Real values from the local replay of 27 Dec 2026: the price band advertisements of Ujin Pharma and
 * Travelstack are scans, and their misreads replaced the contacts the text pages had given.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  persistFilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';

const IPO_ID = 'd07363bf-f928-4ccd-8a1a-f3f71842e7ec';
const RHP = { id: 'rhp', docType: 'RHP', filingDate: '2026-12-10', sha256: 'a'.repeat(64) };
type Contacts = Partial<Record<'complianceOfficer' | 'complianceOfficerEmail' | 'complianceOfficerPhone', string | null>>;
const NAMES = { complianceOfficer: 'compliance_officer', complianceOfficerEmail: 'compliance_officer_email', complianceOfficerPhone: 'compliance_officer_phone' } as const;

async function run({ stored, read, mark = 'OCR', printed, textColumns = [] }: { stored: Contacts; read: Contacts; mark?: 'OCR' | 'MIXED' | 'TEXT'; printed?: Contacts; textColumns?: string[] }) {
  const details = vi.fn(async (_id: string, _values: Record<string, unknown>) => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Ujin Pharma Limited', slug: 'ujin-pharma', segment: 'MAINBOARD', offeringType: 'IPO', status: 'OPEN', closeDate: '2099-01-10' })),
    },
    financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn() },
    fieldSources: {
      findByField: vi.fn(async (_i: string, table: string, column: string) =>
        table === 'ipo_details' && stored[column as keyof Contacts]
          ? { source: 'DRHP', dataLineage: { docType: 'RHP', documentId: RHP.id, ocr: { sourceText: 'TEXT' } } }
          : null
      ),
      trackFieldUpdate: vi.fn(async () => ({})),
    },
    ipoDetailsWriter: { upsert: details },
    ocrPrecedence: {
      storedDetails: vi.fn(async () => stored),
      finalDocumentRead: vi.fn(async () => false),
      corrigendumOnFile: vi.fn(async () => false),
      ocrDocument: vi.fn(async () => ({ filingDate: '2026-12-15' })),
      textReceipts: vi.fn(async (_i: string, _t: string, column: string) => {
        const value = (printed ?? stored)[column as keyof Contacts];
        return value ? [{ value, document: RHP }] : [];
      }),
    },
  } as unknown as FilingPersisterDeps;

  const fields: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(read)) {
    if (textColumns.includes(column)) {
      fields[NAMES[column as keyof Contacts & keyof typeof NAMES]] = { value, page: 2, check: { name: column, passed: true } };
      continue;
    }
    fields[NAMES[column as keyof Contacts & keyof typeof NAMES]] = { value, page: 1, ...(mark === 'MIXED' ? { pages: [1, 2] } : {}), ...(mark === 'TEXT' ? {} : { confidence: 0.77 }), check: { name: column, passed: true } };
  }
  await persistFilingExtraction(
    IPO_ID,
    { doc_type: 'PRICE_BAND_AD', source_doc: 'ad.pdf', pages: 2, ocr_pages: mark === 'TEXT' ? [] : [1], extraction_status: 'OK', unit: 'millions', fiscal_years: [], fields } as never,
    { docType: 'PRICE_BAND_AD', apply: true, documentId: 'advert' },
    deps
  );
  return (details.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
}

const UJIN = { complianceOfficerEmail: 'cs@ujinpharma.com' };
const TRAVELSTACK = { complianceOfficer: 'Bharat Sachdev', complianceOfficerEmail: 'compliance@travelplusapp.com', complianceOfficerPhone: '+91-11-41170189' };
const TRAVELSTACK_SCAN = { complianceOfficer: 'Bharat Sachdey', complianceOfficerEmail: 'compliance@travelplusapp', complianceOfficerPhone: '+91-1 1-41170189' };

describe('filing-persister: a scanned reading never replaces a text-read compliance contact (OD-391)', () => {
  it("keeps Ujin's email", async () => {
    const written = await run({ stored: UJIN, read: { complianceOfficerEmail: 'cs@ujinphama.com' } });
    expect(written).not.toHaveProperty('complianceOfficerEmail');
  });

  it.each(['OCR', 'MIXED'] as const)("keeps Travelstack's officer, email and phone against a %s reading", async (mark) => {
    const written = await run({ stored: TRAVELSTACK, read: TRAVELSTACK_SCAN, mark });
    for (const column of Object.keys(TRAVELSTACK)) expect(written).not.toHaveProperty(column);
  });

  it('a scanned reading still fills an empty contact that a text page printed (OD-307)', async () => {
    const written = await run({ stored: { complianceOfficerEmail: null }, read: UJIN, printed: UJIN });
    expect(written.complianceOfficerEmail).toBe('cs@ujinpharma.com');
  });

  it('a scanned reading no text page printed leaves an empty contact empty (OD-307)', async () => {
    const written = await run({ stored: { complianceOfficerEmail: null }, read: UJIN });
    expect(written).not.toHaveProperty('complianceOfficerEmail');
  });

  it('fills no blank from a scan that names another officer (W3: one person, one document)', async () => {
    const stored = { complianceOfficer: 'Bharat Sachdev', complianceOfficerPhone: null };
    const read = { complianceOfficer: 'Asha Rao', complianceOfficerPhone: '+91-11-41170000' };
    const written = await run({ stored, read, printed: { ...stored, complianceOfficerPhone: '+91-11-41170000' } });
    expect(written).not.toHaveProperty('complianceOfficer');
    expect(written).not.toHaveProperty('complianceOfficerPhone');
  });

  it('fills no blank from a scan that cannot be tied to the stored officer', async () => {
    const stored = { complianceOfficer: 'Bharat Sachdev', complianceOfficerPhone: null };
    const read = { complianceOfficerPhone: '+91-11-41170000' };
    const written = await run({ stored, read, printed: { ...stored, ...read } });
    expect(written).not.toHaveProperty('complianceOfficerPhone');
  });

  it('writes no part of a new officer whose name is text-read and whose email and phone are scanned', async () => {
    const read = { complianceOfficer: 'Asha Rao', complianceOfficerEmail: 'asha@travelplusapp.com', complianceOfficerPhone: '+91-11-41170000' };
    const written = await run({ stored: TRAVELSTACK, read, textColumns: ['complianceOfficer'] });
    for (const column of Object.keys(TRAVELSTACK)) expect(written).not.toHaveProperty(column);
  });

  it.each([
    ['a new officer text-read, with the unchanged phone scanned', { complianceOfficer: 'Asha Rao', complianceOfficerEmail: 'asha@travelplusapp.com' }],
    ["the same officer's new text-read email, with the unchanged phone scanned", { complianceOfficer: 'Bharat Sachdev', complianceOfficerEmail: 'bharat@travelplusapp.com' }],
  ])('writes %s', async (_name, text) => {
    const read = { ...text, complianceOfficerPhone: TRAVELSTACK.complianceOfficerPhone };
    const written = await run({ stored: TRAVELSTACK, read, textColumns: ['complianceOfficer', 'complianceOfficerEmail'] });
    expect(written.complianceOfficerEmail).toBe(text.complianceOfficerEmail);
  });

  it('fills a blank from a scan that names the same officer', async () => {
    const stored = { complianceOfficer: 'Bharat Sachdev', complianceOfficerPhone: null };
    const read = { complianceOfficer: 'Bharat Sachdev', complianceOfficerPhone: '+91-11-41170000' };
    const written = await run({ stored, read, printed: { ...stored, ...read } });
    expect(written.complianceOfficerPhone).toBe('+91-11-41170000');
  });

  it('a text reading from a newer document still replaces an older one', async () => {
    const written = await run({ stored: UJIN, read: { complianceOfficerEmail: 'compliance@ujinpharma.com' }, mark: 'TEXT' });
    expect(written.complianceOfficerEmail).toBe('compliance@ujinpharma.com');
  });
});
