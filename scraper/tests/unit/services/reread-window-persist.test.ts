import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/services/step-ledger-recorders.js', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  writeSteps: vi.fn(async () => 1),
  recordLiveStep: vi.fn(async () => 1),
}));

import { switchesReadWith } from '../../../src/services/document-read-switches.js';
import { requestReread, settleRereadRequest } from '../../../src/services/reread-window.js';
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

  // Review R2373-B1: one fetch-state row holds the reader version of every document of that type.
  it('does not stamp the shared state row while an older copy of that type is held back', async () => {
    const docs = [doc({ ...read, type: 'PRICE_BAND_AD' }), doc({ id: 'doc-2', type: 'PRICE_BAND_AD' })];
    const d = deps(docs, {
      rereadAllowed: vi.fn(async () => false),
      loadStates: vi.fn(async () => [{ id: 's-ad', docType: 'PRICE_BAND_AD', documentId: 'doc-1', extractedAt: null, extractorVersion: 'extract_filing.py@2026-09-26' }]),
    });
    expect((await processPendingFilings(IPO, d)).spawned).toBe(1);
    expect(d.setDocumentExtractionState).toHaveBeenCalledWith(expect.objectContaining({ documentId: 'doc-2', status: 'COMPLETED' }));
    expect(d.setFetchStateExtracted).not.toHaveBeenCalled();
  });

  it('does not stamp it either when the older copy has no file left to read', async () => {
    const docs = [doc({ ...read, type: 'RHP', sha256: 'b'.repeat(64) }), doc({ id: 'doc-2', type: 'RHP' })];
    const d = deps(docs, {
      rereadAllowed: vi.fn(async () => false),
      fileExists: (p: string) => !p.includes('b'.repeat(8)),
    });
    expect((await processPendingFilings(IPO, d)).spawned).toBe(1);
    expect(d.setFetchStateExtracted).not.toHaveBeenCalled();
  });

  it('does not stamp the anchor state row while an older anchor report is held back', async () => {
    const type = 'ANCHOR_ALLOCATION_REPORT';
    const d = deps([doc({ ...read, type }), doc({ id: 'doc-2', type })], {
      rereadAllowed: vi.fn(async () => false),
      loadStates: vi.fn(async () => [{ id: 's-anchor', docType: type, documentId: 'doc-1', extractedAt: null, extractorVersion: 'extract_filing.py@2026-09-26' }]),
      runAnchorPersist: vi.fn(async () => ({ kind: 'persisted' as const, summary: { skippedBlankNames: 0, investorsWritten: 3 } }) as never),
    });
    expect((await processPendingFilings(IPO, d)).anchorsPersisted).toBe(1);
    expect(d.setFetchStateExtracted).not.toHaveBeenCalled();
  });

  it('stamps as before inside the window', async () => {
    const docs = [doc({ ...read, type: 'PRICE_BAND_AD' }), doc({ id: 'doc-2', type: 'PRICE_BAND_AD' })];
    const d = deps(docs, { rereadAllowed: vi.fn(async () => true) });
    await processPendingFilings(IPO, d);
    expect(d.setFetchStateExtracted).toHaveBeenCalled();
  });
});

describe('D177: a named request is done after one finished read', () => {
  const two = () => [doc({ ...read }), doc({ ...read, id: 'doc-2', type: 'PROSPECTUS', sha256: 'b'.repeat(64) })];
  const redisWith = () => {
    const hash = new Map<string, string>();
    return {
      hash,
      hset: async (_k: string, f: string, v: string) => hash.set(f, v),
      hget: async (_k: string, f: string) => hash.get(f) ?? null,
      hgetall: async () => Object.fromEntries(hash),
      hdel: async (_k: string, f: string) => hash.delete(f),
      expire: async () => 1,
    };
  };
  const named = async (docs: CandidateDocument[], overrides: Partial<AutoPersistDeps> = {}) => {
    const redis = redisWith();
    await requestReread(redis, IPO.id);
    const d = deps(docs, {
      rereadAllowed: vi.fn(async () => true),
      settleRereadRequest: (ipoId, targets, completed, reasons) => settleRereadRequest(redis, ipoId, targets, completed, reasons),
      ...overrides,
    });
    return { redis, d };
  };

  it('is removed once every document it owed has been read', async () => {
    const { redis, d } = await named(two());
    await processPendingFilings(IPO, d);
    expect(redis.hash.has(IPO.id)).toBe(false);
  });

  it('is kept, with the reason, when a read fails, and removed when that document is read later', async () => {
    const docs = two();
    const { redis, d } = await named(docs, {
      setDocumentExtractionState: vi.fn(async (a: { documentId: string; status: string; error?: string | null }) => {
        const row = docs.find((x) => x.id === a.documentId)!;
        Object.assign(row, { extractionStatus: a.status, extractionError: a.error ?? null });
      }),
      runExtractor: vi.fn((a: { docType: string }) => a.docType === 'PROSPECTUS'
        ? { ok: false as const, error: 'reader crashed' }
        : { ok: true as const, extraction: { doc_type: 'RHP', extraction_status: 'OK', fields: {} } as never }),
    });
    await processPendingFilings(IPO, d);
    const kept = JSON.parse(redis.hash.get(IPO.id)!);
    expect(kept.owed).toEqual(['doc-2']);
    expect(kept.reason).toContain('reader crashed');

    Object.assign(docs[1], { extractionStatus: 'PENDING', extractedAt: null, extractionError: null, retryCount: 0 });
    await processPendingFilings(IPO, { ...d, loadDocuments: vi.fn(async () => [docs[1]]), runExtractor: deps([]).runExtractor });
    expect(redis.hash.has(IPO.id)).toBe(false);
  });

  it('is kept when the spawn budget leaves a document unread', async () => {
    const { redis, d } = await named(two(), { spawnBudget: { remaining: 1 } });
    await processPendingFilings(IPO, d);
    expect(JSON.parse(redis.hash.get(IPO.id)!).owed).toHaveLength(1);
  });

  it('is left alone when nothing was owed or read', async () => {
    const { redis, d } = await named([doc(read)], { fileExists: () => false });
    await processPendingFilings(IPO, d);
    expect(redis.hash.has(IPO.id)).toBe(true);
  });

  // Review R2373-B2: a purged final never reaches `pending`, so it must be owed on its own.
  it('is kept while an old final filing has no file yet, and removed once it is read', async () => {
    let back = false;
    const docs = two();
    const { redis, d } = await named(docs, {
      fileExists: (p: string) => back || !p.includes('b'.repeat(8)),
      setDocumentExtractionState: vi.fn(async () => undefined),
    });
    await processPendingFilings(IPO, d);
    const kept = JSON.parse(redis.hash.get(IPO.id)!);
    expect(kept.owed).toEqual(['doc-2']);
    expect(kept.reason).toContain('no stored file');

    back = true;
    await processPendingFilings(IPO, { ...d, loadDocuments: vi.fn(async () => [docs[1]]) });
    expect(redis.hash.has(IPO.id)).toBe(false);
  });

  it('does not owe a purged final already on the current version', async () => {
    const { redis, d } = await named(two(), {
      fileExists: (p: string) => !p.includes('b'.repeat(8)),
      loadStates: vi.fn(async () => [
        { id: 's-1', docType: 'RHP', documentId: 'doc-1', extractedAt: null, extractorVersion: 'extract_filing.py@2026-09-26' },
        { id: 's-2', docType: 'PROSPECTUS', documentId: 'doc-2', extractedAt: new Date(), extractorVersion: EXTRACTOR_VERSION, readSwitches: switchesReadWith('PROSPECTUS') },
      ]),
    });
    await processPendingFilings(IPO, d);
    expect(redis.hash.has(IPO.id)).toBe(false);
  });
});

