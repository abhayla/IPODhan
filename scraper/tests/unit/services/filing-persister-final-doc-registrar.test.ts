/**
 * A13: a value the DRHP put in a cover column is replaced by the RHP's own read.
 * Real values: prod lohia-corp-ltd, provenance-readings run 51233406798 (23 Dec 2026):
 * stored 'Link Intime India Private Limited' (field_sources source DRHP, no lineage),
 * receipts DRHP = Link Intime, RHP = MUFG Intime.
 */
import { describe, it, expect, vi } from 'vitest';

const { upsertIPOMock } = vi.hoisted(() => ({ upsertIPOMock: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: upsertIPOMock }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';

const IPO_ID = '809bb20e-a1ad-44e9-9e94-6ebfa972453a';
const DRAFT = 'Link Intime India Private Limited';
const FINAL = 'MUFG Intime India Private Limited';

type Field = FilingExtraction['fields'][string];

function value(v: unknown, page = 0): Field {
  return { value: v, page, check: { name: 'c', passed: true }, state: 'VALUE' } as unknown as Field;
}
function missed(reason: string): Field {
  return { value: null, page: null, check: { name: 'not_extractable', passed: true, detail: reason }, state: 'MISSED' } as unknown as Field;
}

function extraction(docType: string, fields: Record<string, Field>): FilingExtraction {
  return {
    doc_type: docType,
    source_doc: 'rkfal.pdf',
    pages: 496,
    extraction_status: 'OK',
    unit: 'lakhs',
    fiscal_years: [],
    fields,
  } as FilingExtraction;
}

function makeDeps(stored: { leadManagers?: string[]; registrar?: string } = {}) {
  const replaceForIpo = vi.fn(async () => []);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'R K Fashion Accessories Limited',
        slug: 'r-k-fashion-accessories-ltd',
        segment: 'SME',
        offeringType: 'IPO',
        status: 'UPCOMING',
        listingExchanges: ['NSE'],
        ...stored,
      })),
    },
    financialStatements: { upsert: vi.fn(async (r: unknown) => r), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn(async (r: unknown) => r) },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo },
    brlmTrackRecord: { upsert: vi.fn(async (r: unknown) => r) },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn(async () => ({})) },
    // The real writer runs `afterWriteInTx` inside its transaction with the columns it wrote.
    ipoDetailsWriter: {
      upsert: vi.fn(
        async (
          _id: string,
          values: Record<string, unknown>,
          opts?: { afterWriteInTx?: (tx: unknown, w: Record<string, unknown>) => Promise<void> }
        ) => {
          await opts?.afterWriteInTx?.('tx-1', values);
        }
      ),
    },
  } as unknown as FilingPersisterDeps;
  return { deps, replaceForIpo };
}

describe('filing-persister: final document over the draft (A13)', () => {
  it('an RHP replaces the registrar the DRHP stored', async () => {
    const h = makeDeps({ registrar: DRAFT });
    (h.deps.fieldSources as unknown as Record<string, unknown>).findByField = vi.fn(async () => ({ source: 'DRHP', dataLineage: null }));
    (h.deps as unknown as Record<string, unknown>).ocrPrecedence = {
      storedDetails: async () => null,
      documentRef: async () => null,
      textReceipts: async () => [{ value: DRAFT, documentId: '7c5561ff', docType: 'DRHP', filingDate: null }],
    };
    await persistFilingExtraction(IPO_ID, extraction('RHP', { registrar_name: value(FINAL) }), { docType: 'RHP', apply: true }, h.deps);
    expect((upsertIPOMock.mock.calls[0]?.[1] as Record<string, unknown> | undefined)?.registrar).toBe(FINAL);
  });
});
