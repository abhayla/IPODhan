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
const BRLM = 'Affinity Global Capital Market Private Limited';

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

const receiptOf = (value: unknown, docType: string) => ({
  value: typeof value === 'string' ? value : JSON.stringify(value),
  document: { docType, documentId: `doc-${docType}`, filingDate: null },
});

async function run(opts: {
  stored: { registrar?: string; leadManagers?: string[] };
  printedBy: Array<{ value: unknown; docType: string }>;
  fields?: Record<string, Field>;
  source?: string | null;
  docType?: string;
  locked?: string[];
  track?: ReturnType<typeof vi.fn>;
}) {
  upsertIPOMock.mockClear();
  const h = makeDeps(opts.stored);
  const deps = h.deps as unknown as Record<string, any>;
  deps.fieldSources.findByField = vi.fn(async () =>
    opts.source === null ? null : { source: opts.source ?? 'DRHP', dataLineage: null }
  );
  if (opts.track) deps.fieldSources.trackFieldUpdate = opts.track;
  deps.ocrPrecedence = {
    storedDetails: async () => null,
    documentRef: async () => null,
    textReceipts: async () => opts.printedBy.map((p) => receiptOf(p.value, p.docType)),
  };
  if (opts.locked) {
    deps.protectionFilter = vi.fn(async (_id: string, t: string, data: Record<string, unknown>) => {
      const filtered = { ...data };
      if (t === 'ipos') for (const c of opts.locked!) delete filtered[c];
      return { filtered };
    });
  }
  const docType = opts.docType ?? 'RHP';
  await persistFilingExtraction(IPO_ID, extraction(docType, opts.fields ?? { registrar_name: value(FINAL) }), { docType, apply: true }, h.deps);
  return (upsertIPOMock.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
}

const fromDraft = [{ value: DRAFT, docType: 'DRHP' }];

describe('filing-persister: final document over the draft (A13)', () => {
  it('an RHP replaces the registrar the DRHP stored', async () => {
    expect((await run({ stored: { registrar: DRAFT }, printedBy: fromDraft })).registrar).toBe(FINAL);
  });

  it('a PROSPECTUS replaces the registrar the RHP stored', async () => {
    const written = await run({ stored: { registrar: DRAFT }, printedBy: [{ value: DRAFT, docType: 'RHP' }], docType: 'PROSPECTUS' });
    expect(written.registrar).toBe(FINAL);
  });

  it('a draft read after the RHP never replaces the RHP value', async () => {
    const written = await run({ stored: { registrar: DRAFT }, printedBy: [{ value: DRAFT, docType: 'RHP' }], docType: 'DRHP' });
    expect(written).not.toHaveProperty('registrar');
  });

  it.each(['NSE', 'BSE', 'CHITTORGARH', 'ADMIN', null])('a stored value owned by %s is never replaced', async (source) => {
    expect(await run({ stored: { registrar: DRAFT }, printedBy: fromDraft, source })).not.toHaveProperty('registrar');
  });

  it('a locked field is not written', async () => {
    expect(await run({ stored: { registrar: DRAFT }, printedBy: fromDraft, locked: ['registrar'] })).not.toHaveProperty('registrar');
  });

  it('an RHP silent on the registrar leaves it alone', async () => {
    const written = await run({ stored: { registrar: DRAFT }, printedBy: fromDraft, fields: { lead_managers: value([BRLM]) } });
    expect(written).not.toHaveProperty('registrar');
  });

  it('a value no document is known to have printed is kept', async () => {
    expect(await run({ stored: { registrar: DRAFT }, printedBy: [] })).not.toHaveProperty('registrar');
  });

  it('lead managers: the whole list is replaced, never merged', async () => {
    const stored = ['Old Capital Limited'];
    const written = await run({
      stored: { leadManagers: stored },
      printedBy: [{ value: stored, docType: 'DRHP' }],
      fields: { lead_managers: value([BRLM]) },
    });
    expect(written.leadManagers).toEqual([BRLM]);
  });

  it('lead managers: a shorter list is not written', async () => {
    const stored = ['Old Capital Limited', 'Second Capital Limited'];
    const written = await run({
      stored: { leadManagers: stored },
      printedBy: [{ value: stored, docType: 'DRHP' }],
      fields: { lead_managers: value([BRLM]) },
    });
    expect(written).not.toHaveProperty('leadManagers');
  });

  // Review B1: the walk writes no lineage, and the consolidator keeps a list whose document it cannot
  // tell, while the BRLM rows would still be rebuilt from the new list.
  it('records which document printed a walk-written list before writing the new one', async () => {
    const stored = ['Old Capital Limited'];
    const track = vi.fn(async () => ({}));
    const written = await run({
      stored: { leadManagers: stored },
      printedBy: [{ value: stored, docType: 'DRHP' }],
      fields: { lead_managers: value([BRLM]) },
      track,
    });
    expect(written.leadManagers).toEqual([BRLM]);
    expect(track).toHaveBeenCalledWith(
      expect.objectContaining({ fieldName: 'leadManagers', source: 'DRHP', dataLineage: { docType: 'DRHP', documentId: 'doc-DRHP' } })
    );
  });

  it('keeps the stored list when that record cannot be written', async () => {
    const stored = ['Old Capital Limited'];
    const written = await run({
      stored: { leadManagers: stored },
      printedBy: [{ value: stored, docType: 'DRHP' }],
      fields: { lead_managers: value([BRLM]) },
      track: vi.fn(async (input: { updatedBy?: string; fieldName?: string }) => {
        if (input.fieldName === 'leadManagers') throw new Error('field_sources down');
        return {};
      }),
    });
    expect(written).not.toHaveProperty('leadManagers');
  });
});
