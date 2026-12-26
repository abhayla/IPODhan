import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/services/step-ledger-recorders.js', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  writeSteps: vi.fn(async () => 1),
  recordLiveStep: vi.fn(async () => 1),
}));

import { processPendingFilings, EXTRACTOR_VERSION, type AutoPersistDeps, type CandidateDocument } from '../../../src/services/filing-auto-persist.js';

const IPO = { id: 'ipo-1', companyName: 'Old Issue Ltd', slug: 'old-issue-ltd', segment: 'MAINBOARD' };
const doc = (o: Partial<CandidateDocument>): CandidateDocument => ({
  id: 'doc-1', type: 'RHP', sha256: 'a'.repeat(64), extractionStatus: 'PENDING', extractedAt: null, retryCount: 0, updatedAt: null, ...o,
});
const read = { extractionStatus: 'COMPLETED' as const, extractedAt: new Date('2026-12-01T00:00:00Z') };

function deps(docs: CandidateDocument[], overrides: Partial<AutoPersistDeps> = {}): AutoPersistDeps {
  return {
    loadDocuments: vi.fn(async () => docs),
    loadStates: vi.fn(async () => docs.map((d) => ({ id: `s-${d.id}`, docType: d.type, documentId: d.id, extractedAt: null, extractorVersion: 'extract_filing.py@2026-09-26' }))),
    runExtractor: vi.fn(() => ({ ok: true as const, extraction: { doc_type: 'RHP', extraction_status: 'OK', fields: {} } as never })),
    persistFiling: vi.fn(async () => ({ written: {}, skipped_protected: [], skipped_cross_document_disagreement: [], skipped_failed_check: [], skipped_no_column: [], skipped_no_unit: [], skipped_unit_mismatch: [], ipos_fields: [], applied: true })) as never,
    persisterDeps: { protectionFilter: vi.fn() } as never,
    setDocumentExtractionState: vi.fn(async () => undefined),
    setFetchStateExtracted: vi.fn(async () => undefined),
    invalidateCaches: vi.fn(async () => undefined),
    fileExists: () => true,
    storeDir: 'C:/store',
    version: EXTRACTOR_VERSION,
    ...overrides,
  };
}

describe('D177: an IPO outside the window is not re-read on any path', () => {
  it('spawns nothing for an already read document and stamps nothing', async () => {
    const d = deps([doc(read)], { rereadAllowed: vi.fn(async () => false) });
    const result = await processPendingFilings(IPO, d);
    expect(result).toMatchObject({ spawned: 0, rereadsOutsideWindow: 1 });
    expect(d.runExtractor).not.toHaveBeenCalled();
    expect(d.setFetchStateExtracted).not.toHaveBeenCalled();
    expect(d.setDocumentExtractionState).not.toHaveBeenCalled();
  });

  it('still makes the first read of a new document', async () => {
    const d = deps([doc(read), doc({ id: 'doc-2', type: 'PROSPECTUS' })], { rereadAllowed: vi.fn(async () => false) });
    const result = await processPendingFilings(IPO, d);
    expect(result).toMatchObject({ spawned: 1, rereadsOutsideWindow: 1 });
  });

  it('re-reads when the IPO is in the window or named', async () => {
    const d = deps([doc(read)], { rereadAllowed: vi.fn(async () => true) });
    expect((await processPendingFilings(IPO, d)).spawned).toBe(1);
  });

  it('skips re-reads, not first reads, when the window cannot be read', async () => {
    const d = deps([doc(read), doc({ id: 'doc-2', type: 'PROSPECTUS' })], { rereadAllowed: vi.fn(async () => { throw new Error('db down'); }) });
    expect(await processPendingFilings(IPO, d)).toMatchObject({ spawned: 1, rereadsOutsideWindow: 1 });
  });
});
