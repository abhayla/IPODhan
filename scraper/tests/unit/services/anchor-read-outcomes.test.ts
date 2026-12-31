/**
 * E-anchor-names-cut (requirement 2B.11): every way one read of an anchor letter can end, what is stored after it,
 * and what a reader therefore sees. The page shows the stored list, so "stored unchanged" is "page unchanged".
 *
 * | read                                  | stored anchor list                   | a reader sees            | read again          |
 * |---------------------------------------|--------------------------------------|--------------------------|---------------------|
 * | ok                                    | the names read whole                 | whole names              | no (COMPLETED)      |
 * | names cannot be proven whole          | blank names, shares and amounts kept | rows with no name        | no (COMPLETED)      |
 * | figures do not reconcile              | unchanged                            | the earlier list, if any | new reader or file  |
 * | ran out of time (reader or 120 s)     | unchanged                            | the earlier list, if any | yes, next pass      |
 * | ran out of time, at the cap           | unchanged                            | the earlier list, if any | new reader or file  |
 * | reader program missing                | unchanged                            | the earlier list, if any | yes, up to 3 times  |
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

const spawnSyncMock = vi.fn();
vi.mock('node:child_process', () => ({ spawnSync: (...a: unknown[]) => spawnSyncMock(...a) }));
vi.mock('../../../src/services/step-ledger-recorders.js', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  writeSteps: vi.fn(async () => 1),
  recordLiveStep: vi.fn(async () => 1),
}));

import { extractPageTexts, SIDECAR_TIMEOUT_MS } from '../../../src/scrapers/anchor-investors-scraper.js';
import { classifyAnchorAutoOutcome, type AnchorAutoOutcome } from '../../../src/services/anchor-auto-persist.js';
import { persistAnchorReport } from '../../../src/services/anchor-persister.js';
import {
  documentExtractionBlocked,
  processPendingFilings,
  EXTRACTOR_VERSION as V,
  UNFINISHED_READ_CAPS,
  type AutoPersistDeps,
  type CandidateDocument,
} from '../../../src/services/filing-auto-persist.js';

type Row = { name: string; type: string; shares: number; amount: number; percentOfIssue: number; nameWhole?: boolean; nameUnproven?: boolean };
const row = (name: string, shares: number, extra: Partial<Row> = {}): Row => ({
  name, type: 'Unknown', shares, amount: shares / 1e5, percentOfIssue: 50, ...extra,
});
const STORED = [row('ALPHA MID CAP FUND', 1000), row('BETA SMALL CAP FUND', 2000)];
const READ = [row('ALPHA FLEXI CAP FUND', 1000, { nameWhole: true }), row('BETA SMALL CAP FUND', 2000, { nameWhole: true })];
const IPO = { id: '11111111-1111-1111-1111-111111111111', companyName: 'Aranda Test Ltd', slug: 'aranda-test-ltd', segment: 'MAINBOARD' };

/** The page list and the document row, kept across passes as the database keeps them. */
function world() {
  const stored = { list: STORED.map((r) => ({ ...r })) };
  const document: CandidateDocument = {
    id: 'anchor-1', type: 'ANCHOR_ALLOCATION_REPORT', sha256: 'b'.repeat(64),
    extractionStatus: 'PENDING', extractedAt: null, extractionError: null, retryCount: 0, updatedAt: null,
  };
  let reads = 0;
  const run = async (read: () => Promise<AnchorAutoOutcome>) => {
    const deps: AutoPersistDeps = {
      loadDocuments: async () => [{ ...document }],
      loadStates: async () => [],
      runExtractor: vi.fn() as never,
      persistFiling: vi.fn() as never,
      persisterDeps: { protectionFilter: vi.fn() } as never,
      runAnchorPersist: async () => {
        reads++;
        return read();
      },
      setDocumentExtractionState: async (s) => {
        document.extractionStatus = s.status;
        if (s.error !== undefined) document.extractionError = s.error;
        if (s.retryCount !== undefined) document.retryCount = s.retryCount;
      },
      setFetchStateExtracted: async () => undefined,
      invalidateCaches: async () => undefined,
      fileExists: () => true,
      storeDir: 'C:/store',
      version: V,
    };
    await processPendingFilings(IPO, deps);
  };
  const names = () => stored.list.map((r) => r.name);
  return { stored, document, run, names, reads: () => reads };
}

/** A read that reached the figures: the real save step, then the real outcome map. */
const readLetter = (w: ReturnType<typeof world>, investorList: Row[], printedShares?: number) => async () => {
  const shares = investorList.reduce((s, r) => s + r.shares, 0);
  const amount = investorList.reduce((s, r) => s + r.amount, 0);
  const summary = await persistAnchorReport(IPO.id, { companyName: IPO.companyName, apply: true }, {
    scrapeAnchorReport: async () => ({
      bidDate: new Date('2026-12-10T00:00:00Z'),
      totalSharesOffered: shares,
      totalAmountRaised: amount,
      anchorInvestorsCount: investorList.length,
      lockIn50PercentDate: null,
      lockInRemainingDate: null,
      printedTotalShares: printedShares ?? shares,
      printedTotalAmountRaised: amount,
      printedCount: null,
      percentageCheckPassed: true,
      sharesTimesPriceCheckPassed: true,
      rowErrors: 0,
      investorList,
    }),
    anchorInvestorRepository: { findByIPOId: async () => ({ investorList: w.stored.list }) },
    ipoRepository: { findById: async () => ({ companyName: IPO.companyName }) },
    persist: (async (_repo: unknown, _id: string, data: { investorList: Row[] }) => {
      w.stored.list = data.investorList;
      return 'row';
    }) as never,
  });
  return classifyAnchorAutoOutcome({ summary });
};

/** A read the reader program never finished: the real spawn reader, then the real outcome map. */
const readFails = (spawned: Record<string, unknown>) => async () => {
  spawnSyncMock.mockReturnValue({ status: null, signal: null, stdout: '', stderr: '', ...spawned });
  const failure = extractPageTexts('C:/store/x.pdf') as { ok: false; kind: never; reason: string };
  return classifyAnchorAutoOutcome({ failure });
};
const OUT_OF_TIME = { status: 0, stdout: '{"timed_out": true, "cause": "ruled tables: out of time at 55 s"}' };
const KILLED_AT_120S = { signal: 'SIGTERM', error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) };
const NO_READER = { status: 127, stderr: "nice: '/srv/venv/bin/python': No such file or directory" };

const STORED_NAMES = STORED.map((r) => r.name);

beforeEach(() => spawnSyncMock.mockReset());

describe('one read of an anchor letter', () => {
  it('ok: the names read whole are stored', async () => {
    const w = world();
    await w.run(readLetter(w, READ));
    expect(w.names()).toEqual(['ALPHA FLEXI CAP FUND', 'BETA SMALL CAP FUND']);
    expect(w.document.extractionStatus).toBe('COMPLETED');
  });

  it('names unproven: blank names are stored and the figures kept', async () => {
    const w = world();
    await w.run(readLetter(w, READ.map((r) => ({ ...r, nameWhole: false, nameUnproven: true }))));
    expect(w.names()).toEqual(['', '']);
    expect(w.stored.list.map((r) => r.shares)).toEqual([1000, 2000]);
    expect(w.document.extractionStatus).toBe('COMPLETED');
  });

  it('figures do not reconcile: the stored list is untouched and the row waits for a new reader or file', async () => {
    const w = world();
    await w.run(readLetter(w, READ, 999));
    expect(w.names()).toEqual(STORED_NAMES);
    expect(w.document.extractionStatus).toBe('FAILED');
    expect(documentExtractionBlocked(w.document, V).blocked).toBe(true);
  });

  it.each([
    ['the reader ran out of time', OUT_OF_TIME, 'out of time at 55 s'],
    ['the 120 s limit killed the reader', KILLED_AT_120S, `timed out after ${SIDECAR_TIMEOUT_MS}ms`],
  ])('%s once: nothing is written and the next pass reads it again', async (_what, spawned, reason) => {
    const w = world();
    await w.run(readFails(spawned));
    expect(w.names()).toEqual(STORED_NAMES);
    expect(w.document.extractionStatus).toBe('FAILED');
    expect(w.document.extractionError).toContain(reason);
    expect(documentExtractionBlocked(w.document, V)).toEqual({ blocked: false });

    await w.run(readLetter(w, READ));
    expect(w.reads()).toBe(2);
    expect(w.names()[0]).toBe('ALPHA FLEXI CAP FUND');
    expect(w.document.extractionStatus).toBe('COMPLETED');
  });

  it.each([
    ['the reader ran out of time', OUT_OF_TIME],
    ['the 120 s limit killed the reader', KILLED_AT_120S],
  ])('%s at the cap: parked with a reason, no more reads until a new reader or file', async (_what, spawned) => {
    const w = world();
    const cap = UNFINISHED_READ_CAPS.SIDECAR_TIMEOUT;
    for (let i = 0; i < cap + 2; i++) await w.run(readFails(spawned));
    expect(cap).toBe(3);
    expect(w.reads()).toBe(cap);
    expect(w.names()).toEqual(STORED_NAMES);
    expect(w.document.extractionError).toMatch(/^UNFINISHED_EXHAUSTED: 3\/3 SIDECAR_TIMEOUT: SIDECAR_TIMEOUT:3@\d+:anchor: /);
    expect(documentExtractionBlocked(w.document, V).blocked).toBe(true);
    expect(documentExtractionBlocked(w.document, 'extract_filing.py@next').blocked).toBe(false);
  });

  it('reader program missing: nothing is written and it is read again, at most 3 times', async () => {
    const w = world();
    for (let i = 0; i < 5; i++) await w.run(readFails(NO_READER));
    expect(w.reads()).toBe(3);
    expect(w.names()).toEqual(STORED_NAMES);
    expect(w.document.extractionStatus).toBe('FAILED');
    expect(documentExtractionBlocked(w.document, V).blocked).toBe(true);
  });
});
