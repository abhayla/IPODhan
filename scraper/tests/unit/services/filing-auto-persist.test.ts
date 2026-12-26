import { switchesReadWith } from '../../../src/services/document-read-switches';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** MINOR-1: spawnSync is mocked at the module boundary so the ENOENT/python3 retry is testable. */
const spawnSyncMock = vi.fn();
vi.mock('node:child_process', () => ({ spawnSync: (...args: unknown[]) => spawnSyncMock(...args) }));

/**
 * W-178: `withLowPriority` is mocked at the module boundary, DEFAULTING to a
 * pass-through (no `nice` wrap) so every pre-existing test in this file that
 * asserts `spawnSyncMock.mock.calls[0][0] === 'python'` keeps working
 * unchanged — those tests are about the ENOENT/python3-retry and
 * PYTHON_BIN resolution logic, not about CPU-priority wrapping. The
 * dedicated "nice-wrapped spawn on Linux" describe block below overrides
 * this per-test to exercise the wrapped shape.
 */
const lowPrioritySpawnMock = vi.fn((bin: string, args: string[]) => ({ bin, args }));
/**
 * W-178c round 2: the box lock moved INSIDE the python extractor process
 * (`scripts/box_lock.py`) — there is no `withBoxLock` spawn wrap left to
 * mock. `EXTRACTOR_BUSY_EXIT_CODE` (75) is still the contract: python now
 * calls `sys.exit(75)` itself, and this file's status-75 tests import the
 * constant below rather than hardcoding a bare literal.
 */
vi.mock('../../../src/utils/low-priority-spawn.js', () => ({
  withLowPriority: (...args: unknown[]) => lowPrioritySpawnMock(...(args as [string, string[]])),
  EXTRACTOR_BUSY_EXIT_CODE: 75,
}));

/**
 * D-15 lift: mutable so tests can flip ENABLE_SME_FILING_AUTO_PERSIST per case without
 * re-importing the module (same pattern as document-cycle-passes.test.ts). Both flags
 * default to false — production shape — and are reset in afterEach. Declared via
 * vi.hoisted so it exists by the time the hoisted vi.mock factory below runs.
 */
const MOCK_FEATURE_FLAGS = vi.hoisted(() => ({
  ENABLE_FILING_AUTO_PERSIST: false,
  ENABLE_SME_FILING_AUTO_PERSIST: false,
}));
vi.mock('../../../src/config/feature-flags.js', () => ({ FEATURE_FLAGS: MOCK_FEATURE_FLAGS }));

/**
 * S-02 — the automatic extract + persist path.
 *
 * The step-ledger writer is mocked at the module boundary: these tests are about
 * WHAT the service decides to do (spawn / not spawn / persist / refuse), and the
 * mapping from a run to ledger rows is tested as a pure function in
 * step-ledger-recorders.test.ts. Mocking it here also keeps the tests free of a
 * database and a Redis connection.
 */
const recordedSteps: { ipoId: string; writes: { stepId: string; status: string }[] }[] = [];
vi.mock('../../../src/services/step-ledger-recorders.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    writeSteps: vi.fn(async (ipoId: string, writes: never[]) => {
      recordedSteps.push({ ipoId, writes: writes as never });
      return writes.length;
    }),
    recordLiveStep: vi.fn(async (ipoId: string, stepId: string) => {
      recordedSteps.push({ ipoId, writes: [{ stepId, status: 'DONE' }] });
      return 1;
    }),
  };
});

import {
  selectPendingFilings,
  processPendingFilings,
  autoPersistEnabled,
  smeAutoPersistEnabled,
  documentExtractionBlocked,
  defaultExtractorRunner,
  EXTRACTOR_VERSION,
  ANCHOR_DOC_TYPE,
  AUTO_PERSIST_DOC_TYPES,
  EXTRACTABLE_DOC_TYPES,
  MAX_EXTRACTION_ATTEMPTS,
  parseBlockedVersion,
  withBlockedVersion,
  EXTRACTION_BLOCKED_ERROR,
  buildBlockedMarker,
  parseBlockedMarker,
  EXTRACTOR_MEMORY_CEILING_EXIT,
  HARD_FAILURE_MARKER,
  withFailedVersion,
  classifyFailure,
  w45PairGroup,
  parseHardFailureCount,
  markHardFailure,
  isMemoryAbortStderr,
  DEFAULT_MAX_SPAWNS_PER_CYCLE as DEFAULT_MAX_SPAWNS_PER_CYCLE_REAL,
  // OD-55: `EXTRACT_TIMEOUT_MS` is GONE — the owner removed the per-document
  // budget, so there is no `spawns x budget` product left to assert against.
  // The lock invariant is now sized on ONE document running to the
  // hung-process ceiling, which is what these tests check instead.
  HUNG_PROCESS_CEILING_MS as HUNG_PROCESS_CEILING_MS_REAL,
  CHILD_HUNG_CEILING_MS as CHILD_HUNG_CEILING_MS_REAL,
  ANCHOR_PASS_RESERVE_MS as ANCHOR_PASS_RESERVE_MS_REAL,
  resolveAdmissionExtractionStatus,
  REREAD_SINCE_DEFAULT,
  isNeverRead,
  type AutoPersistDeps,
  type CandidateDocument,
} from '../../../src/services/filing-auto-persist.js';
import type { FilingExtraction, PersistFilingSummary } from '../../../src/services/filing-persister.js';
import logger from '../../../src/utils/logger.js';
import { documentPath } from '../../../src/services/document-store.js';
import { EXTRACTOR_BUSY_EXIT_CODE } from '../../../src/utils/low-priority-spawn.js';
import { CorrigendumReaderBusyError } from '../../../src/services/corrigendum-reader.js';

const SHA = 'a'.repeat(64);
const IPO = { id: 'ipo-1', companyName: 'Rays Of Belief Ltd', slug: 'rays-of-belief-ltd', segment: 'MAINBOARD' };

const doc = (o: Partial<CandidateDocument> = {}): CandidateDocument => ({
  id: 'doc-1',
  type: 'RHP',
  sha256: SHA,
  extractionStatus: 'PENDING',
  extractedAt: null,
  retryCount: 0,
  updatedAt: null,
  ...o,
});

const extraction = (): FilingExtraction => ({
  doc_type: 'RHP',
  extraction_status: 'OK',
  unit: 'MILLION',
  fiscal_years: [2024],
  fields: { price_band_floor: { value: 100, page: 1, check: { name: 'c', passed: true, detail: 'ok' } } } as never,
});

const summary = (o: Partial<PersistFilingSummary> = {}): PersistFilingSummary => ({
  written: { promoters: 3 },
  skipped_protected: [],
  skipped_cross_document_disagreement: [],
  skipped_failed_check: [],
  skipped_no_column: [],
  skipped_no_unit: [],
  skipped_unit_mismatch: [],
  ipos_fields: ['issueSize'],
  applied: true,
  ...o,
});

function deps(overrides: Partial<AutoPersistDeps> = {}): AutoPersistDeps {
  return {
    loadDocuments: vi.fn(async () => [doc()]),
    loadStates: vi.fn(async () => [
      { id: 'state-1', docType: 'RHP', documentId: 'doc-1', extractedAt: null, extractorVersion: null },
    ]),
    runExtractor: vi.fn(() => ({ ok: true as const, extraction: extraction() })),
    persistFiling: vi.fn(async () => summary()) as never,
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

beforeEach(() => {
  recordedSteps.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.ENABLE_FILING_AUTO_PERSIST;
  MOCK_FEATURE_FLAGS.ENABLE_FILING_AUTO_PERSIST = false;
  MOCK_FEATURE_FLAGS.ENABLE_SME_FILING_AUTO_PERSIST = false;
});

// ------------------------------------------------------ MEMORY_ABORT_STDERR_RE

describe('isMemoryAbortStderr — round 5 MINOR-1 (Killed word-boundary anchor)', () => {
  it('matches the shell OOM-killer message', () => {
    expect(isMemoryAbortStderr('Killed')).toBe(true);
    expect(isMemoryAbortStderr('some output\nKilled\n')).toBe(true);
  });

  it('does NOT match unrelated stderr text merely containing "skilled" or lowercase "killed" in prose', () => {
    // Previously unanchored + case-insensitive: the old single regex was
    // `/…|Killed/i`, which matched "skilled" (contains the substring
    // "killed" is false lexically, but the old pattern had no word boundary
    // so it matched inside "skilled" too) and lowercase "killed" inside
    // unrelated prose (e.g. a worker-pool log line) — both are the
    // adversarial repros named in the brief and must not match at all.
    expect(isMemoryAbortStderr('warning: this route reassigns the skilled worker pool')).toBe(false);
    expect(isMemoryAbortStderr('note: previously killed by user via CTRL+C, retrying')).toBe(false);
  });

  it('does NOT match an incidental mention of MemoryError inside a comment/log line, only an actual exception line', () => {
    expect(
      isMemoryAbortStderr(
        'Traceback (most recent call last):\n  # NOTE: this branch previously mentions MemoryError in a comment, not a real exception\n  ValueError: bad input\n'
      )
    ).toBe(false);
    expect(isMemoryAbortStderr('Traceback (most recent call last):\nMemoryError: \n')).toBe(true);
    expect(isMemoryAbortStderr('MemoryError')).toBe(true);
  });

  it('matches a real Python traceback ending with a bare or colon-suffixed MemoryError line followed by a trailing newline', () => {
    expect(isMemoryAbortStderr('Traceback (most recent call last):\n  ...\nMemoryError\n')).toBe(true);
    expect(isMemoryAbortStderr('Traceback (most recent call last):\n  ...\nMemoryError: x\n')).toBe(true);
  });
});

// --------------------------------------------------------------------- flag

describe('the flag is off unless it is explicitly on', () => {
  it('autoPersistEnabled() is false with the env var unset — production behaviour is unchanged', () => {
    // FEATURE_FLAGS is evaluated at import time from an env that does not set
    // ENABLE_FILING_AUTO_PERSIST, which is exactly the production shape today.
    expect(autoPersistEnabled()).toBe(false);
  });
});

// ---------------------------------------------------- selectPendingFilings

describe('selectPendingFilings — what still needs extracting', () => {
  const states = [
    { docType: 'RHP', documentId: 'doc-1', extractedAt: null, extractorVersion: null },
  ];
  const exists = () => true;

  it('never reads a switched-off anchor report (another company\'s, set aside by the repair)', () => {
    const off = doc({ id: 'off', type: 'ANCHOR_ALLOCATION_REPORT', isActive: false });
    const on = doc({ id: 'on', type: 'ANCHOR_ALLOCATION_REPORT' });
    const { pending, skipped } = selectPendingFilings('ipo-1', [off, on], [], { fileExists: exists });
    expect(pending.map((d) => d.id)).toEqual(['on']);
    expect(skipped[0]).toContain('switched off');
  });

  it('picks up a stored, never-extracted document', () => {
    const { pending } = selectPendingFilings('ipo-1', [doc()], states, { fileExists: exists });
    expect(pending.map((d) => d.type)).toEqual(['RHP']);
  });

  it('SKIPS a document already extracted by the current extractor version (no second spawn)', () => {
    const { pending, skipped } = selectPendingFilings(
      'ipo-1',
      [doc({ extractionStatus: 'COMPLETED', extractedAt: new Date() })],
      [{ docType: 'RHP', documentId: 'doc-1', extractedAt: new Date(), extractorVersion: EXTRACTOR_VERSION }],
      { fileExists: exists, version: EXTRACTOR_VERSION }
    );
    expect(pending).toHaveLength(0);
    expect(skipped[0]).toContain('already extracted');
  });

  // OD-320 review B1: an RHP re-typed to PROSPECTUS keeps its old state row pointing at the document.
  it.each(['own row first', 'other row first'])(
    'a read stamped on the own-type row is done, whatever row also points at the document (%s)',
    (order) => {
      const own = { docType: 'PROSPECTUS', documentId: null, extractedAt: new Date(), extractorVersion: EXTRACTOR_VERSION };
      const other = { docType: 'RHP', documentId: 'doc-1', extractedAt: new Date(), extractorVersion: 'old-version' };
      const { pending } = selectPendingFilings(
        'ipo-1',
        [doc({ type: 'PROSPECTUS', extractionStatus: 'COMPLETED', extractedAt: new Date() })],
        order === 'own row first' ? [own, other] : [other, own],
        { fileExists: exists, version: EXTRACTOR_VERSION }
      );
      expect(pending).toHaveLength(0);
    }
  );

  it('RE-extracts the same document after an extractor version bump', () => {
    const { pending } = selectPendingFilings(
      'ipo-1',
      [doc({ extractionStatus: 'COMPLETED', extractedAt: new Date() })],
      [{ docType: 'RHP', documentId: 'doc-1', extractedAt: new Date(), extractorVersion: 'old-version' }],
      { fileExists: exists, version: EXTRACTOR_VERSION }
    );
    expect(pending).toHaveLength(1);
  });

  it('skips a doc type the extractor does not understand, and one with no stored file', () => {
    const { pending, skipped } = selectPendingFilings(
      'ipo-1',
      [doc({ type: 'BIDDING_CENTERS' }), doc({ id: 'doc-2', type: 'DRHP' })],
      states,
      { fileExists: () => false }
    );
    expect(pending).toHaveLength(0);
    expect(skipped.join(' ')).toContain('not an extractable doc type');
    expect(skipped.join(' ')).toContain('no stored file');
  });

  it('skips a document with no sha256 — we cannot name its file on disk', () => {
    const { pending, skipped } = selectPendingFilings('ipo-1', [doc({ sha256: null })], states, { fileExists: exists });
    expect(pending).toHaveLength(0);
    expect(skipped[0]).toContain('no sha256');
  });
});

// --------------------------------- W-142: SME anchor ZIP root cause (RED) --

describe('selectPendingFilings — W-142 root cause: ANCHOR_ALLOCATION_REPORT is never extractable', () => {
  const states = [
    { docType: 'ANCHOR_ALLOCATION_REPORT', documentId: 'doc-1', extractedAt: null, extractorVersion: null },
  ];
  const exists = () => true;

  /**
   * W-142: 7 SME IPOs (Ashutosh, Qualiance, Shantiinor, ...) have an
   * ANCHOR_ALLOCATION_REPORT `documents` row — correctly discovered from an
   * NSE Emerge `ANCHOR_<SYM>.zip` URL and correctly unwrapped/stored as a
   * plain PDF on disk by `document-discovery-runner.ts` (verified live:
   * downloading + unzipping ANCHOR_ASHUTOSH.zip and ANCHOR_QUALIANCE.zip
   * yields a normal, text-layer PDF each) — stuck at `extraction_status
   * PENDING` forever. The ZIP-vs-PDF shape of the source URL is a red
   * herring: `selectPendingFilings` drops EVERY `ANCHOR_ALLOCATION_REPORT`
   * document before the extractor ever runs, via the type allow-list at
   * `filing-auto-persist.ts` `EXTRACTABLE_DOC_TYPES` (`['PRICE_BAND_AD',
   * 'RHP', 'DRHP', 'PROSPECTUS']` — no anchor type at all), regardless of
   * segment (SME or MAINBOARD) or whether the stored file is a PDF or was
   * unwrapped from a zip. This test documents that gap directly: a stored,
   * correctly-hashed anchor document is never selected as pending.
   *
   * This is intentionally RED against the current code and is NOT closed by
   * a one-line allow-list edit alone — see the fix-plan note on
   * `EXTRACTABLE_DOC_TYPES` below and the PR description for why the full
   * fix (wiring real anchor-table extraction into the auto-persist door) is
   * out of scope for this change.
   */
  it('selects a stored SME anchor allocation report (unwrapped from an NSE Emerge ZIP) as pending', () => {
    const { pending, skipped } = selectPendingFilings(
      'ipo-1',
      [doc({ id: 'doc-1', type: 'ANCHOR_ALLOCATION_REPORT' })],
      states,
      { fileExists: exists }
    );
    expect(skipped.join(' ')).not.toContain('not an extractable doc type');
    expect(pending.map((d) => d.type)).toEqual(['ANCHOR_ALLOCATION_REPORT']);
  });
});

// -------------------------------------------------- processPendingFilings

describe('processPendingFilings — the happy path', () => {
  it('spawns the extractor once, persists with apply:true through the shared deps, and invalidates caches', async () => {
    const withFile = deps();
    const r2 = await processPendingFilings(IPO, withFile);

    expect(r2.considered).toBe(1);
    expect(r2.spawned).toBe(1);
    expect(r2.persisted).toBe(1);
    expect(withFile.runExtractor).toHaveBeenCalledTimes(1);

    const persistCall = (withFile.persistFiling as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(persistCall[0]).toBe('ipo-1');
    expect(persistCall[2]).toMatchObject({ docType: 'RHP', apply: true, documentId: 'doc-1', sourceSha: SHA });
    // The SAME dependency set the CLI uses, protection filter included.
    expect(persistCall[3]).toBe(withFile.persisterDeps);
    expect(persistCall[3].protectionFilter).toBeDefined();

    expect(withFile.setDocumentExtractionState).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-1', status: 'IN_PROGRESS', retryCount: 1 })
    );
    expect(withFile.setDocumentExtractionState).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-1', status: 'COMPLETED' })
    );
    expect(withFile.setDocumentExtractionState).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-1', status: 'COMPLETED', retryCount: 0 })
    );
    expect(withFile.setFetchStateExtracted).toHaveBeenCalledWith({
      stateId: 'state-1',
      extractedAt: expect.any(Date),
      extractorVersion: EXTRACTOR_VERSION,
      readSwitches: '',
    });
    expect(withFile.invalidateCaches).toHaveBeenCalledWith('rays-of-belief-ltd');

    const ids = recordedSteps.flatMap((r) => r.writes.map((w) => w.stepId));
    expect(ids).toEqual(expect.arrayContaining(['E1', 'E9', 'E10', 'G1', 'G3', 'G4', 'J1']));
  });

  it('a second run over an already-extracted document spawns NO python at all', async () => {
    const d = deps({
      loadDocuments: vi.fn(async () => [doc({ extractionStatus: 'COMPLETED', extractedAt: new Date() })]),
      loadStates: vi.fn(async () => [
        { id: 'state-1', docType: 'RHP', documentId: 'doc-1', extractedAt: new Date(), extractorVersion: EXTRACTOR_VERSION },
      ]),
    });
    const result = await processPendingFilings(IPO, d);
    expect(result.spawned).toBe(0);
    expect(d.runExtractor).not.toHaveBeenCalled();
    expect(d.persistFiling).not.toHaveBeenCalled();
  });
});

// -------------------------------------------------------- D-15 segment gate

describe('processPendingFilings — the D-15 segment gate (SME not validated yet)', () => {
  const SME_IPO = { ...IPO, segment: 'SME' };

  it('an SME candidate: no spawn, no persist, one E1 NOT_AVAILABLE_YET row with reason sme_not_validated', async () => {
    const d = deps();
    const result = await processPendingFilings(SME_IPO, d);

    expect(d.loadDocuments).not.toHaveBeenCalled();
    expect(d.loadStates).not.toHaveBeenCalled();
    expect(d.runExtractor).not.toHaveBeenCalled();
    expect(d.persistFiling).not.toHaveBeenCalled();
    expect(result.spawned).toBe(0);
    expect(result.persisted).toBe(0);
    expect(result.considered).toBe(0);

    expect(recordedSteps).toHaveLength(1);
    expect(recordedSteps[0]).toMatchObject({
      ipoId: 'ipo-1',
      writes: [
        expect.objectContaining({
          stepId: 'E1',
          status: 'NOT_AVAILABLE_YET',
          evidence: { reason: 'sme_not_validated' },
        }),
      ],
    });
  });

  it('an SME candidate never consumes the cycle-wide spawn budget', async () => {
    const d = deps({ spawnBudget: { remaining: 3 } });
    await processPendingFilings(SME_IPO, d);
    expect(d.spawnBudget!.remaining).toBe(3);
  });

  it('a MAINBOARD candidate is unaffected by the gate (control)', async () => {
    const d = deps();
    const result = await processPendingFilings(IPO, d);
    expect(result.spawned).toBe(1);
    expect(result.persisted).toBe(1);
    expect(d.loadDocuments).toHaveBeenCalled();
  });
});

// --------------------------------------------- D-15 lift (SME auto-persist)

describe('processPendingFilings — the D-15 lift behind ENABLE_SME_FILING_AUTO_PERSIST', () => {
  const SME_IPO = { ...IPO, segment: 'SME' };

  it('flag OFF (default): smeAutoPersistEnabled() is false — production behaviour is unchanged', () => {
    expect(smeAutoPersistEnabled()).toBe(false);
  });

  it('flag ON: an SME candidate spawns the extractor with sme:true and issue-size, persists through the same door, and writes no sme_not_validated row', async () => {
    MOCK_FEATURE_FLAGS.ENABLE_SME_FILING_AUTO_PERSIST = true;
    const smeIpoWithIssueSize = { ...SME_IPO, issueSize: 5_00_00_000 };
    const d = deps();

    const result = await processPendingFilings(smeIpoWithIssueSize, d);

    expect(d.loadDocuments).toHaveBeenCalled();
    expect(d.runExtractor).toHaveBeenCalledWith(
      expect.objectContaining({ sme: true, issueSizeRupees: 5_00_00_000 })
    );
    expect(result.spawned).toBe(1);
    expect(result.persisted).toBe(1);
    // The SAME write door MAINBOARD uses — persistFiling called with the shared persisterDeps.
    expect(d.persistFiling).toHaveBeenCalled();
    const persistCall = (d.persistFiling as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(persistCall[3]).toBe(d.persisterDeps);

    const writesByIpo = recordedSteps.filter((r) => r.ipoId === smeIpoWithIssueSize.id);
    const evidenceReasons = writesByIpo.flatMap((r) =>
      r.writes.map((w) => (w as unknown as { evidence?: { reason?: string } }).evidence?.reason)
    );
    expect(evidenceReasons).not.toContain('sme_not_validated');
  });

  it('flag ON does not change a MAINBOARD candidate', async () => {
    MOCK_FEATURE_FLAGS.ENABLE_SME_FILING_AUTO_PERSIST = true;
    const d = deps();
    const result = await processPendingFilings(IPO, d);
    expect(result.spawned).toBe(1);
    expect(result.persisted).toBe(1);
    expect(d.runExtractor).toHaveBeenCalledWith(expect.objectContaining({ sme: false }));
  });
});

describe('processPendingFilings — failures are recorded, never fatal', () => {
  it('an extractor failure writes BLOCKED E-rows with no due time (#959), marks IN_PROGRESS with retryCount 1, and FAILED with retryCount unchanged', async () => {
    const d = deps({ runExtractor: vi.fn(() => ({ ok: false as const, error: 'extractor exited 1: boom' })) });

    const result = await processPendingFilings(IPO, d);

    expect(result.failed).toBe(1);
    expect(result.persisted).toBe(0);
    expect(d.persistFiling).not.toHaveBeenCalled();

    const eWrites = recordedSteps.flatMap((r) => r.writes).filter((w) => w.stepId.startsWith('E'));
    expect(eWrites).toHaveLength(10);
    for (const w of eWrites) {
      expect(w.status).toBe('BLOCKED');
      expect((w as { error?: string }).error).toContain('boom');
      expect((w as { nextDueAt?: Date | null }).nextDueAt).toBeNull();
    }
    // Round 4: the attempt is counted at the IN_PROGRESS stamp (transition 1) —
    // retryCount 1 written THERE, and the subsequent FAILED write (transition
    // 3) leaves retryCount unchanged (no retryCount key at all).
    expect(d.setDocumentExtractionState).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-1', status: 'IN_PROGRESS', retryCount: 1 })
    );
    const failedCall = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'FAILED'
    );
    expect(failedCall[0]).not.toHaveProperty('retryCount');
    expect(failedCall[0].error).toContain('extractor: ');
    expect(failedCall[0].error).toContain('boom');
  });

  it('OD-36 (item 22 slice 22-5): a password-protected PDF is recorded MANUAL_REVIEW on the FIRST attempt — TERMINAL, never the ordinary FAILED/backoff path', async () => {
    const d = deps({
      runExtractor: vi.fn(() => ({
        ok: false as const,
        error: 'PDF_PASSWORD_PROTECTED: PDFPasswordIncorrect()',
        passwordProtected: true,
      })),
    });

    const result = await processPendingFilings(IPO, d);

    expect(result.failed).toBe(1);
    expect(d.persistFiling).not.toHaveBeenCalled();

    // TERMINAL: MANUAL_REVIEW on attempt 1, not FAILED-with-backoff — the
    // #959 backoff timer never applies to this document, because no retry
    // could ever supply the missing password.
    const manualReviewCall = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'MANUAL_REVIEW'
    );
    expect(manualReviewCall).toBeDefined();
    expect(manualReviewCall[0]).toMatchObject({ documentId: 'doc-1', status: 'MANUAL_REVIEW' });
    expect(manualReviewCall[0].error).toContain('PDF_PASSWORD_PROTECTED');
    // Never written as plain FAILED for this cause.
    const failedCall = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'FAILED'
    );
    expect(failedCall).toBeUndefined();
  });

  it('(e) a persist throw is FAILED (never PENDING), retryCount unchanged, and does not throw out of the service', async () => {
    const d = deps({
      persistFiling: vi.fn(async () => {
        throw new Error('unique constraint violated');
      }) as never,
    });

    const result = await processPendingFilings(IPO, d);
    expect(result.failed).toBe(1);
    const g3 = recordedSteps.flatMap((r) => r.writes).find((w) => w.stepId === 'G3');
    expect(g3.status).toBe('FAILED');
    expect(d.invalidateCaches).not.toHaveBeenCalled();

    const failedCall = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'FAILED'
    );
    expect(failedCall[0].error).toContain('persist: ');
    expect(failedCall[0].error).toContain('unique constraint violated');
    expect(failedCall[0]).not.toHaveProperty('retryCount');
  });

  it('#1420: a failed re-read clear leaves the document re-readable (FAILED, REREAD_CLEAR_FAILED count 1), never stamped done at the new version', async () => {
    const d = deps({ persistFiling: vi.fn(async () => summary({ reread_answers_error: 'REREAD_CLEAR_FAILED: deadlock detected' })) as never });
    await processPendingFilings(IPO, d);
    expect(d.setFetchStateExtracted).not.toHaveBeenCalled();
    const calls = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(calls.find((c) => c.status === 'COMPLETED')).toBeUndefined();
    const failed = calls.find((c) => c.status === 'FAILED');
    expect(failed.error).toMatch(/^REREAD_CLEAR_FAILED:1(@\d+)?:REREAD_CLEAR_FAILED: deadlock detected/);
  });

  it('#1420: a clear that keeps failing is parked at the unfinished-read cap, not retried forever', async () => {
    const prior = `REREAD_CLEAR_FAILED:2@1:REREAD_CLEAR_FAILED: deadlock detected @failed-at:${EXTRACTOR_VERSION}#aaaaaaaaaaaaaaaa`;
    const d = deps({
      loadDocuments: vi.fn(async () => [doc({ extractionStatus: 'FAILED', extractionError: prior })]),
      persistFiling: vi.fn(async () => summary({ reread_answers_error: 'REREAD_CLEAR_FAILED: deadlock detected' })) as never,
    });
    await processPendingFilings(IPO, d);
    const failed = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]).find((c) => c.status === 'FAILED');
    expect(failed?.error).toContain('UNFINISHED_EXHAUSTED: 3/3 REREAD_CLEAR_FAILED');
  });

  it('T-500 (#402): a persist throw carries a wrapped drizzle error — the log line names cause.message and cause.code', async () => {
    const dbError = new Error('Failed query: insert into "ipo_details" ...') as Error & {
      cause?: { message: string; code: string };
    };
    dbError.cause = {
      message: 'duplicate key value violates unique constraint "ipo_details_ipo_id_unique"',
      code: '23505',
    };
    const d = deps({
      persistFiling: vi.fn(async () => {
        throw dbError;
      }) as never,
    });
    const errorSpy = vi.spyOn(logger, 'error');

    await processPendingFilings(IPO, d);

    const call = errorSpy.mock.calls.find((c) => c[1] === 'Filing persist failed (non-fatal)');
    expect(call).toBeDefined();
    const logObj = call?.[0] as Record<string, unknown>;
    expect(logObj.cause).toBe('duplicate key value violates unique constraint "ipo_details_ipo_id_unique"');
    expect(logObj.code).toBe('23505');
  });

  it('W-178c round 2: a busy (box-lock) extractor result reverts a PENDING document to PENDING, unchanged, and refunds the spawn budget', async () => {
    const spawnBudget = { remaining: 3 };
    const d = deps({
      spawnBudget,
      runExtractor: vi.fn(() => ({
        ok: false as const,
        error: 'extractor skipped this cycle: another extractor holds the box lock (W-178c)',
        busy: true,
      })),
    });

    const result = await processPendingFilings(IPO, d);

    expect(result.failed).toBe(0);
    expect(result.spawned).toBe(0);
    expect(result.skipped.some((s) => s.includes('box lock (W-178c)'))).toBe(true);
    // The spawn budget consumed before the (never-actually-run) attempt is
    // refunded — a contended cycle does not burn its budget on nothing.
    expect(spawnBudget.remaining).toBe(3);

    const eWrites = recordedSteps.flatMap((r) => r.writes).filter((w) => w.stepId.startsWith('E'));
    expect(eWrites).toHaveLength(0);

    // IN_PROGRESS (retryCount 1) is stamped before the spawn, same as any
    // other attempt — then reverted straight back to the row's PRE-attempt
    // status (PENDING here) with the PRE-attempt retryCount (0), never a
    // FAILED status at all, and with NO `error` key at all (never `null`) —
    // omitting it leaves whatever error string the row already carried
    // untouched instead of clobbering it.
    expect(d.setDocumentExtractionState).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-1', status: 'IN_PROGRESS', retryCount: 1 })
    );
    const revertCall = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'PENDING'
    );
    expect(revertCall[0]).toMatchObject({ documentId: 'doc-1', status: 'PENDING', retryCount: 0 });
    expect(revertCall[0]).not.toHaveProperty('error');
    expect(
      (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.some((c) => c[0].status === 'FAILED')
    ).toBe(false);
  });

  it('W-178c round 2: a busy result on a FAILED row (carrying HARD_FAILURE:2) restores FAILED with the exact same error string and retryCount, and refunds the spawn budget', async () => {
    const spawnBudget = { remaining: 2 };
    // #959: failed at an OLDER extractor build, so the version change admits
    // this row into `pendingForThisCall` in the first place — otherwise the
    // busy-revert code under test never runs at all.
    const hardFailureError = withFailedVersion(
      markHardFailure(markHardFailure(null, 'extractor: killed'), 'extractor: killed again'),
      'extract_filing.py@old-build'
    );
    const twentyFiveHoursAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const d = deps({
      spawnBudget,
      loadDocuments: vi.fn(async () => [
        doc({
          extractionStatus: 'FAILED',
          retryCount: 5,
          extractionError: hardFailureError,
          updatedAt: twentyFiveHoursAgo,
        }),
      ]),
      runExtractor: vi.fn(() => ({
        ok: false as const,
        error: 'extractor skipped this cycle: another extractor holds the box lock (W-178c)',
        busy: true,
      })),
    });

    const result = await processPendingFilings(IPO, d);

    expect(result.failed).toBe(0);
    expect(spawnBudget.remaining).toBe(2);

    const revertCall = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'FAILED'
    );
    expect(revertCall).toBeDefined();
    expect(revertCall[0]).toMatchObject({ documentId: 'doc-1', status: 'FAILED', retryCount: 5 });
    // The error key is OMITTED (not re-written, not nulled) — the row's own
    // HARD_FAILURE:2 marker and failed-at tag survive the busy revert untouched.
    expect(revertCall[0]).not.toHaveProperty('error');
  });

  it('W-178c round 2: a busy result on a MANUAL_REVIEW-revived row returns it to its prior parked state, not PENDING', async () => {
    const spawnBudget = { remaining: 4 };
    // Encoded at an OLDER version than EXTRACTOR_VERSION — `documentExtractionBlocked`
    // only revives a MANUAL_REVIEW row when the encoded version no longer
    // matches the current one (a same-version encoding stays permanently
    // blocked, per the (g) tests above).
    const parkedError = withBlockedVersion('operator flagged for manual check', 'old-version');
    const d = deps({
      spawnBudget,
      loadDocuments: vi.fn(async () => [
        doc({ extractionStatus: 'MANUAL_REVIEW', retryCount: 10, extractionError: parkedError }),
      ]),
      runExtractor: vi.fn(() => ({
        ok: false as const,
        error: 'extractor skipped this cycle: another extractor holds the box lock (W-178c)',
        busy: true,
      })),
    });

    const result = await processPendingFilings(IPO, d);

    expect(result.failed).toBe(0);
    expect(spawnBudget.remaining).toBe(4);

    // A MANUAL_REVIEW revival stamps retryCount 1 at IN_PROGRESS (transition
    // 6), then the busy revert restores the row to MANUAL_REVIEW with the
    // ORIGINAL pre-attempt retryCount (10) — never PENDING, and never the
    // in-flight revival's retryCount.
    expect(d.setDocumentExtractionState).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-1', status: 'IN_PROGRESS', retryCount: 1 })
    );
    const revertCall = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'MANUAL_REVIEW'
    );
    expect(revertCall).toBeDefined();
    expect(revertCall[0]).toMatchObject({ documentId: 'doc-1', status: 'MANUAL_REVIEW', retryCount: 10 });
    expect(revertCall[0]).not.toHaveProperty('error');
    expect(
      (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.some((c) => c[0].status === 'PENDING')
    ).toBe(false);
  });

  it("W-178c round 3 (MAJOR-1): a busy revert restores the row's ORIGINAL updatedAt — the backoff clock must not advance on a skip", async () => {
    const spawnBudget = { remaining: 2 };
    const originalUpdatedAt = new Date('2026-01-01T00:00:00.000Z');
    const d = deps({
      spawnBudget,
      loadDocuments: vi.fn(async () => [
        doc({
          extractionStatus: 'FAILED',
          retryCount: 5,
          updatedAt: originalUpdatedAt,
          extractionError: withFailedVersion('extractor: boom', 'extract_filing.py@old-build'),
        }),
      ]),
      runExtractor: vi.fn(() => ({
        ok: false as const,
        error: 'extractor skipped this cycle: another extractor holds the box lock (W-178c)',
        busy: true,
      })),
    });

    await processPendingFilings(IPO, d);

    const revertCall = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'FAILED'
    );
    expect(revertCall).toBeDefined();
    // The stored updatedAt is the ORIGINAL pre-attempt value, not a fresh
    // `new Date()` stamp from the revert write itself — otherwise
    // `documentExtractionBlocked`'s backoff gate (anchored on `updatedAt`)
    // would push this FAILED row's next-due-at forward on every contended
    // hit, exactly as if it had genuinely been retried.
    expect(revertCall[0].updatedAt).toBe(originalUpdatedAt);
    expect(revertCall[0]).toMatchObject({ documentId: 'doc-1', status: 'FAILED', retryCount: 5 });
    expect(revertCall[0]).not.toHaveProperty('error');
  });

  it('W-178c round 3 (MAJOR-2): a busy result on the FIRST candidate ends the filing pass for this cycle — the second candidate is never spawned, and the budget is refunded once', async () => {
    const spawnBudget = { remaining: 5 };
    const runExtractor = vi.fn(() => ({
      ok: false as const,
      error: 'extractor skipped this cycle: another extractor holds the box lock (W-178c)',
      busy: true,
    }));
    const d = deps({
      spawnBudget,
      loadDocuments: vi.fn(async () => [
        doc({ id: 'doc-ad', type: 'PRICE_BAND_AD', sha256: 'b'.repeat(64) }),
        doc({ id: 'doc-rhp', type: 'RHP' }),
      ]),
      loadStates: vi.fn(async () => [
        { id: 's1', docType: 'PRICE_BAND_AD', documentId: 'doc-ad', extractedAt: null, extractorVersion: null },
        { id: 's2', docType: 'RHP', documentId: 'doc-rhp', extractedAt: null, extractorVersion: null },
      ]),
      runExtractor,
    });

    const result = await processPendingFilings(IPO, d);

    // Only the FIRST candidate is ever handed to the extractor — the second
    // is left untouched this cycle rather than burning its own 90s wait on
    // a box that just told the first candidate it is busy.
    expect(runExtractor).toHaveBeenCalledTimes(1);
    expect(result.spawned).toBe(0);
    // The one spawn-budget slot consumed by the first (never-actually-run)
    // attempt is refunded exactly once — never decremented again for the
    // skipped second candidate.
    expect(spawnBudget.remaining).toBe(5);
  });

  it('a document-load failure returns an empty result instead of throwing', async () => {
    const d = deps({
      loadDocuments: vi.fn(async () => {
        throw new Error('db down');
      }),
    });
    await expect(processPendingFilings(IPO, d)).resolves.toMatchObject({ considered: 0, spawned: 0 });
  });
});

describe('processPendingFilings — the W-45 paired-agreement gate is not skipped', () => {
  /** The extractor's real series shape: `{ "<fiscal year>": <number> }`. */
  const withRevenue = (revenue: number, unit: string | null = 'MILLION') =>
    ({
      doc_type: 'RHP',
      extraction_status: 'OK',
      unit,
      fiscal_years: [2024],
      fields: {
        revenue_by_fy: {
          value: { '2024': revenue },
          page: 1,
          check: { name: 'revenue_year_series', passed: true, detail: 'ok' },
        },
      },
    }) as unknown as FilingExtraction;

  function pairDeps(adRevenue: number, rhpRevenue: number, unit: string | null = 'MILLION') {
    return deps({
      loadDocuments: vi.fn(async () => [
        doc({ id: 'doc-ad', type: 'PRICE_BAND_AD', sha256: 'b'.repeat(64) }),
        doc({ id: 'doc-rhp', type: 'RHP' }),
      ]),
      loadStates: vi.fn(async () => [
        { id: 's1', docType: 'PRICE_BAND_AD', documentId: 'doc-ad', extractedAt: null, extractorVersion: null },
        { id: 's2', docType: 'RHP', documentId: 'doc-rhp', extractedAt: null, extractorVersion: null },
      ]),
      runExtractor: vi.fn(({ docType }) => ({
        ok: true as const,
        extraction: withRevenue(docType === 'RHP' ? rhpRevenue : adRevenue, unit),
      })),
    });
  }

  const revenueOf = (call: unknown[]) =>
    (call[1] as FilingExtraction).fields?.revenue_by_fy?.value ?? null;

  it('withholds the disagreeing series from BOTH documents when the ad and the RHP disagree', async () => {
    const d = pairDeps(10, 1000);
    const result = await processPendingFilings(IPO, d);

    expect(result.persisted).toBe(2);
    const calls = (d.persistFiling as ReturnType<typeof vi.fn>).mock.calls;
    // The gate ran: the mis-parsed revenue series is gone from both payloads, so
    // neither document's financial block can reach the database.
    for (const call of calls) expect(revenueOf(call)).toBeNull();
  });

  it('lets an AGREEING pair through with the series intact — the gate is not a blanket block', async () => {
    const d = pairDeps(1000, 1000);
    const result = await processPendingFilings(IPO, d);

    expect(result.persisted).toBe(2);
    const calls = (d.persistFiling as ReturnType<typeof vi.fn>).mock.calls;
    for (const call of calls) expect(revenueOf(call)).toEqual({ '2024': 1000 });
  });

  it('persists NOTHING when the two documents state no comparable unit', async () => {
    const d = pairDeps(10, 1000, null);
    const result = await processPendingFilings(IPO, d);

    expect(d.persistFiling).not.toHaveBeenCalled();
    expect(d.invalidateCaches).not.toHaveBeenCalled();
    expect(result.persisted).toBe(0);
    // The refusal is visible in the ledger, not just in a log line.
    const blocked = recordedSteps.flatMap((r) => r.writes).find((w) => w.status === 'BLOCKED');
    expect(blocked?.stepId).toBe('G1');
  });
});

// ---------------------------------------- MAJOR-A: per-document retry gate

describe('documentExtractionBlocked — pure per-document gate logic', () => {
  const now = new Date('2026-09-03T10:00:00Z');
  const V1 = EXTRACTOR_VERSION;

  it('a never-tried document (PENDING, retryCount 0) never blocks', () => {
    expect(
      documentExtractionBlocked({ extractionStatus: 'PENDING', retryCount: 0, updatedAt: null }, V1, now).blocked
    ).toBe(false);
  });

  it('(g) MANUAL_REVIEW at the CURRENT version blocks, regardless of updatedAt', () => {
    expect(
      documentExtractionBlocked(
        { extractionStatus: 'MANUAL_REVIEW', extractionError: `${EXTRACTION_BLOCKED_ERROR}@${V1}`, retryCount: 10, updatedAt: now },
        V1,
        now
      ).blocked
    ).toBe(true);
  });

  it('(g) MANUAL_REVIEW at a DIFFERENT (older) version does not block — eligible again', () => {
    expect(
      documentExtractionBlocked(
        { extractionStatus: 'MANUAL_REVIEW', extractionError: `${EXTRACTION_BLOCKED_ERROR}@old-version`, retryCount: 10, updatedAt: now },
        V1,
        now
      ).blocked
    ).toBe(false);
  });

  // F6 (S-02 round 6): a MANUAL_REVIEW row with NO encoded version at all —
  // an operator set it by hand, or it predates the `@<version>` encoding —
  // must NOT be treated the same as "blocked at an older build". There is no
  // version to compare, so it must stay blocked until a human clears it.
  it('F6 — MANUAL_REVIEW with NO encoded version (operator-set / legacy) BLOCKS, not revives', () => {
    expect(
      documentExtractionBlocked(
        { extractionStatus: 'MANUAL_REVIEW', extractionError: 'operator flagged for manual check', retryCount: 3, updatedAt: now },
        V1,
        now
      ).blocked
    ).toBe(true);
  });

  it('F6 — MANUAL_REVIEW with a null/undefined extractionError BLOCKS, not revives', () => {
    expect(
      documentExtractionBlocked({ extractionStatus: 'MANUAL_REVIEW', extractionError: null, retryCount: 0, updatedAt: now }, V1, now)
        .blocked
    ).toBe(true);
    expect(
      documentExtractionBlocked({ extractionStatus: 'MANUAL_REVIEW', retryCount: 0, updatedAt: now }, V1, now).blocked
    ).toBe(true);
  });

  // #959: the backoff timer is gone — elapsed time never re-admits a FAILED
  // row; only a new extractor version or new bytes do (full contract in
  // extraction-no-backoff-timer.test.ts).
  it('#959 — FAILED with retryCount 1 blocks 5 minutes later AND 30 days later; a new version revives it', () => {
    const fiveMinAgo = new Date(now.getTime() - 5 * 60_000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60_000);
    const extractionError = withFailedVersion('extractor: parse error', V1);
    for (const updatedAt of [fiveMinAgo, thirtyDaysAgo]) {
      expect(documentExtractionBlocked({ extractionStatus: 'FAILED', retryCount: 1, updatedAt, extractionError }, V1).blocked).toBe(
        true
      );
    }
    expect(
      documentExtractionBlocked({ extractionStatus: 'FAILED', retryCount: 1, updatedAt: fiveMinAgo, extractionError }, 'next-build')
    ).toEqual({ blocked: false });
  });

  it('#959 — a killed-mid-extraction IN_PROGRESS row is resumed once with no wait (§2.2 resumability)', () => {
    expect(
      documentExtractionBlocked({ extractionStatus: 'IN_PROGRESS', retryCount: 1, updatedAt: now }, V1, now).blocked
    ).toBe(false);
  });

  it('W-137/#959 round 3 — a hard failure is re-read at the next pass under its count cap (2), parked at it, whatever the age', () => {
    const row = (n: number) => ({
      extractionStatus: 'FAILED',
      retryCount: 5,
      updatedAt: now,
      extractionError: withFailedVersion(`${HARD_FAILURE_MARKER}:${n}@1:extractor exited null: killed`, V1),
    });
    expect(documentExtractionBlocked(row(1), V1)).toEqual({ blocked: false });
    expect(documentExtractionBlocked(row(2), V1)).toMatchObject({ blocked: true, park: true });
    expect(documentExtractionBlocked(row(2), 'next-build').blocked).toBe(false);
  });

  it('W-137/#959 — a SINGLE hard failure is resumed at the next pass with no wait', () => {
    const oneHardFailure = `${HARD_FAILURE_MARKER}:1:extractor exited null: killed`;
    expect(
      documentExtractionBlocked(
        { extractionStatus: 'FAILED', retryCount: 1, updatedAt: now, extractionError: oneHardFailure },
        V1,
        now
      ).blocked
    ).toBe(false);
  });
});

describe('parseHardFailureCount / markHardFailure — W-137 hard-failure marker', () => {
  it('parses the count out of a marked error', () => {
    expect(parseHardFailureCount(`${HARD_FAILURE_MARKER}:3:extractor exited null: boom`)).toBe(3);
  });

  it('returns 0 for null, undefined, and an ordinary (non-marked) error', () => {
    expect(parseHardFailureCount(null)).toBe(0);
    expect(parseHardFailureCount(undefined)).toBe(0);
    expect(parseHardFailureCount('extractor: some parse error')).toBe(0);
  });

  it('markHardFailure starts at 1 with no prior marker, and increments an existing one', () => {
    const at = new Date('2026-09-20T00:00:00Z');
    expect(markHardFailure(null, 'extractor exited null: killed', undefined, undefined, at)).toBe(
      `${HARD_FAILURE_MARKER}:1@${at.getTime()}:extractor exited null: killed`
    );
    // #959 round 1: the window start is carried from the first attempt.
    expect(
      markHardFailure(`${HARD_FAILURE_MARKER}:1@${at.getTime()}:extractor exited null: killed`, 'extractor exited 3: killed again')
    ).toBe(`${HARD_FAILURE_MARKER}:2@${at.getTime()}:extractor exited 3: killed again`);
    expect(parseHardFailureCount(`${HARD_FAILURE_MARKER}:2@${at.getTime()}:x`)).toBe(2);
  });
});

describe('A31c-W2 — dropped bank pieces are logged when the extractor exits 0', () => {
  beforeEach(() => {
    spawnSyncMock.mockReset();
    delete process.env.PYTHON_BIN;
  });

  it('warns with each dropped piece and its cause, and still returns the extraction', () => {
    const warn = vi.spyOn(logger, 'warn');
    spawnSyncMock.mockReturnValueOnce({
      status: 0,
      stdout: JSON.stringify({ fields: {} }),
      stderr:
        "issue_banks: dropped a piece that is not shaped like a bank name: 'Foo'\nissue_banks: dropped a piece holding another label: 'Refund Bank : Axis'\nother noise\n",
    });
    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });
    expect(result.ok).toBe(true);
    const call = warn.mock.calls.find((c) => String(c[1]).includes('dropped bank-name pieces'));
    expect(call?.[0]).toEqual({
      dropped: [
        "a piece that is not shaped like a bank name: 'Foo'",
        "a piece holding another label: 'Refund Bank : Axis'",
      ],
    });
    warn.mockRestore();
  });

  it('is silent when nothing was dropped', () => {
    const warn = vi.spyOn(logger, 'warn');
    spawnSyncMock.mockReturnValueOnce({ status: 0, stdout: JSON.stringify({ fields: {} }), stderr: '' });
    defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });
    expect(warn.mock.calls.some((c) => String(c[1]).includes('dropped bank-name pieces'))).toBe(false);
    warn.mockRestore();
  });
});

describe('defaultExtractorRunner — W-137 hard-failure classification', () => {
  beforeEach(() => {
    spawnSyncMock.mockReset();
    delete process.env.PYTHON_BIN;
  });

  it('a signal-killed process (status null) is reported as a hard failure', () => {
    spawnSyncMock.mockReturnValueOnce({ status: null, signal: 'SIGKILL', stdout: '', stderr: '' });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(result.ok).toBe(false);
    expect((result as { hardFailure?: boolean }).hardFailure).toBe(true);
    expect((result as { error: string }).error).toContain('SIGKILL');
  });

  it('exit code EXTRACTOR_MEMORY_CEILING_EXIT (3) is reported as a hard failure', () => {
    spawnSyncMock.mockReturnValueOnce({
      status: EXTRACTOR_MEMORY_CEILING_EXIT,
      stdout: '',
      stderr: JSON.stringify({ error: 'memory ceiling exceeded (2500 MB)' }),
    });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(result.ok).toBe(false);
    expect((result as { hardFailure?: boolean }).hardFailure).toBe(true);
  });

  it('an ordinary non-zero exit (e.g. bad doc type) is NOT a hard failure', () => {
    spawnSyncMock.mockReturnValueOnce({ status: 2, stdout: '', stderr: 'unknown doc type' });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(result.ok).toBe(false);
    expect((result as { hardFailure?: boolean }).hardFailure).toBe(false);
  });

  it('round 4: a C-level OpenBLAS abort (ordinary exit 1, EMPTY stdout) is still a hard failure — stderr is the only signal', () => {
    spawnSyncMock.mockReturnValueOnce({
      status: 1,
      stdout: '',
      stderr: 'OpenBLAS error: Memory allocation still failed after 10 retries, giving up.',
    });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(result.ok).toBe(false);
    expect((result as { hardFailure?: boolean }).hardFailure).toBe(true);
  });

  it('round 4: an ordinary exit 1 with unrelated stderr stays a SOFT failure', () => {
    spawnSyncMock.mockReturnValueOnce({
      status: 1,
      stdout: '',
      stderr: 'Traceback (most recent call last):\n  File "extract_filing.py", line 42\nValueError: unknown doc type XYZ',
    });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(result.ok).toBe(false);
    expect((result as { hardFailure?: boolean }).hardFailure).toBe(false);
  });

  it('W-178c round 2: EXTRACTOR_BUSY_EXIT_CODE (box_lock.py exits this on a timed-out lock) is classified as busy — not a hard failure', () => {
    spawnSyncMock.mockReturnValueOnce({ status: EXTRACTOR_BUSY_EXIT_CODE, stdout: '', stderr: '' });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(result.ok).toBe(false);
    expect((result as { busy?: boolean }).busy).toBe(true);
    expect((result as { hardFailure?: boolean }).hardFailure).toBeUndefined();
    expect((result as { error: string }).error).toContain('another extractor holds the box lock');
  });
});

describe('processPendingFilings — round 4: a C-level memory abort is written as a hard failure', () => {
  it('an OpenBLAS-abort run (exit 1, empty stdout) reaches setDocumentExtractionState with the HARD_FAILURE marker', async () => {
    const d = deps({
      runExtractor: vi.fn(() => ({
        ok: false as const,
        error: 'extractor exited 1: OpenBLAS error: Memory allocation still failed after 10 retries, giving up.',
        hardFailure: true,
      })),
    });

    const result = await processPendingFilings(IPO, d);

    expect(result.failed).toBe(1);
    const failedCall = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'FAILED'
    );
    expect(failedCall[0].error).toContain(HARD_FAILURE_MARKER);
  });
});

describe('processPendingFilings — W-137 hard-failure marker written end to end (MAJOR-1)', () => {
  /**
   * MAJOR-1 (round 2 review): the pure-function tests above prove
   * `markHardFailure`/`documentExtractionBlocked` are correct in isolation, but
   * nothing proved the SERVICE actually calls `markHardFailure` at the real
   * write site and that a THIRD attempt is refused by the 24h floor. Deleting
   * the `markHardFailure` call at its only call site (~941-943) left every
   * other test in this file green — this test is red against that deletion.
   */
  it('two signal-killed extractions on the same document write HARD_FAILURE:1 then HARD_FAILURE:2, and a third attempt is refused until the version changes (#959)', async () => {
    const makeKilledRunner = () =>
      vi.fn(() => ({ ok: false as const, error: 'extractor exited null (signal SIGKILL): ', hardFailure: true }));

    // --- attempt 1: fresh PENDING document, first hard failure -----------
    const d1 = deps({ runExtractor: makeKilledRunner(), loadDocuments: vi.fn(async () => [doc()]) });
    const r1 = await processPendingFilings(IPO, d1);
    expect(r1.spawned).toBe(1);
    const failed1 = (d1.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'FAILED'
    );
    expect(failed1[0].error).toMatch(/^HARD_FAILURE:1@\d+:extractor: extractor exited null \(signal SIGKILL\): /);
    expect(failed1[0].error.endsWith(withFailedVersion('', EXTRACTOR_VERSION, SHA))).toBe(true);

    // --- attempt 2: document now FAILED with the 1st hard-failure marker,
    // updated 20 minutes ago — clear of the ordinary exponential backoff
    // (retryCount 1 -> 15 min) but still only ONE hard failure, so it is
    // NOT yet held by the 24h floor and the extractor runs again. ---------
    // #959: resumed at the very next pass — no wait at all.
    const docAfterFirstHardFailure = doc({
      extractionStatus: 'FAILED',
      retryCount: 1,
      extractionError: failed1[0].error,
      updatedAt: new Date(),
    });
    const d2 = deps({ runExtractor: makeKilledRunner(), loadDocuments: vi.fn(async () => [docAfterFirstHardFailure]) });
    const r2 = await processPendingFilings(IPO, d2);
    expect(r2.spawned).toBe(1);
    const failed2 = (d2.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'FAILED'
    );
    expect(failed2[0].error).toMatch(
      /^UNFINISHED_EXHAUSTED: 2\/2 HARD_FAILURE: HARD_FAILURE:2@\d+:extractor: extractor exited null \(signal SIGKILL\): /
    );

    // --- attempt 3 (#959 round 3): the 2nd kill reached the cap of 2, so it
    // was parked on the write itself. The extractor MUST NOT be spawned again. ---
    const docAfterSecondHardFailure = doc({
      extractionStatus: 'FAILED',
      retryCount: 2,
      extractionError: failed2[0].error,
      updatedAt: new Date(),
    });
    const d3 = deps({ runExtractor: makeKilledRunner(), loadDocuments: vi.fn(async () => [docAfterSecondHardFailure]) });
    const r3 = await processPendingFilings(IPO, d3);
    expect(r3.spawned).toBe(0);
    expect(d3.runExtractor).not.toHaveBeenCalled();
    expect(r3.skipped.some((s) => /waits for a new extractor version or a new document/.test(s))).toBe(true);
  });
});

// #1247 r1 review (MAJOR): document-cycle.ts's reservation split (item 1) can
// offer the SAME IPO to `processPendingFilings` more than once in one cycle —
// a reservation pre-pass call, then a fresh-pass call. A document a pre-pass
// re-read call HARD-FAILS is stamped FAILED (not COMPLETED), so `isNeverRead`
// reads it as never-read again, and — before `attemptedDocumentIds` — the
// fresh pass spawned the SAME document a second time in the same cycle: a
// second OOM kill on the 2-vCPU box minutes later. HARD_FAILURE's cap is 2
// (UNFINISHED_READ_CAPS), so one hard failure (count 1 < cap 2) does not
// block the gate either — nothing but the new attempted-set stops the second
// spawn.
describe('processPendingFilings — #1247 r1 MAJOR: a document already attempted this cycle is never spawned twice', () => {
  it('a pre-pass re-read that hard-fails is NOT spawned again by a later call sharing attemptedDocumentIds this cycle', async () => {
    const attemptedDocumentIds = new Set<string>();
    const makeKilledRunner = () =>
      vi.fn(() => ({ ok: false as const, error: 'extractor exited null (signal SIGKILL): ', hardFailure: true }));

    // --- call 1 (the reservation pre-pass): fresh PENDING document, hard-fails ---
    const d1 = deps({
      runExtractor: makeKilledRunner(),
      loadDocuments: vi.fn(async () => [doc()]),
      attemptedDocumentIds,
    });
    const r1 = await processPendingFilings(IPO, d1);
    expect(r1.spawned).toBe(1);
    expect(attemptedDocumentIds.has('doc-1')).toBe(true);
    const failed1 = (d1.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'FAILED'
    );
    expect(failed1[0].error).toMatch(/^HARD_FAILURE:1@\d+:/);

    // --- call 2 (the fresh pass, same cycle): the document now reads FAILED
    // with the 1st hard-failure marker — still `isNeverRead` (not COMPLETED)
    // and NOT blocked by the gate (1 hard failure < cap 2) — but it was
    // attempted once already THIS CYCLE via the shared `attemptedDocumentIds`.
    const docAfterHardFailure = doc({
      extractionStatus: 'FAILED',
      retryCount: 1,
      extractionError: failed1[0].error,
      updatedAt: new Date(),
    });
    const d2 = deps({
      runExtractor: makeKilledRunner(),
      loadDocuments: vi.fn(async () => [docAfterHardFailure]),
      attemptedDocumentIds, // SAME shared set — same cycle
    });
    const r2 = await processPendingFilings(IPO, d2);

    expect(r2.spawned).toBe(0);
    expect(d2.runExtractor).not.toHaveBeenCalled();
  });

  // Mutation: without the `attemptedDocumentIds` filter (simulated here by a
  // FRESH, empty set per call — i.e. no cross-call memory, the pre-fix
  // shape), the second call DOES spawn again. Pins the red-on-main baseline.
  it('(mutation baseline) a fresh attemptedDocumentIds per call does NOT stop the second spawn — proves the shared set is load-bearing', async () => {
    const makeKilledRunner = () =>
      vi.fn(() => ({ ok: false as const, error: 'extractor exited null (signal SIGKILL): ', hardFailure: true }));
    const d1 = deps({
      runExtractor: makeKilledRunner(),
      loadDocuments: vi.fn(async () => [doc()]),
      attemptedDocumentIds: new Set<string>(),
    });
    const r1 = await processPendingFilings(IPO, d1);
    const failed1 = (d1.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'FAILED'
    );
    const docAfterHardFailure = doc({
      extractionStatus: 'FAILED',
      retryCount: 1,
      extractionError: failed1[0].error,
      updatedAt: new Date(),
    });
    const d2 = deps({
      runExtractor: makeKilledRunner(),
      loadDocuments: vi.fn(async () => [docAfterHardFailure]),
      attemptedDocumentIds: new Set<string>(), // a DIFFERENT (fresh) set — not shared
    });
    const r2 = await processPendingFilings(IPO, d2);

    expect(r1.spawned).toBe(1);
    expect(r2.spawned).toBe(1); // double-spawned — this is the bug the shared set prevents
  });
});

describe('selectPendingFilings — the per-document retry gate (MAJOR-A)', () => {
  const twoStates = [
    { docType: 'RHP', documentId: 'doc-x', extractedAt: null, extractorVersion: null },
    { docType: 'PROSPECTUS', documentId: 'doc-y', extractedAt: null, extractorVersion: null },
  ];
  const now = new Date('2026-09-03T10:00:00Z');

  it('(a) doc X FAILED 1 attempt 5 min ago and doc Y PENDING -> only Y is selected', () => {
    const x = doc({
      id: 'doc-x',
      type: 'RHP',
      extractionStatus: 'FAILED',
      extractionError: withFailedVersion('extractor: parse error', EXTRACTOR_VERSION),
      retryCount: 1,
      updatedAt: new Date(now.getTime() - 5 * 60_000),
    });
    const y = doc({ id: 'doc-y', type: 'PROSPECTUS', sha256: 'b'.repeat(64), extractionStatus: 'PENDING' });
    const { pending, skipped } = selectPendingFilings('ipo-1', [x, y], twoStates, { fileExists: () => true, now });
    expect(pending.map((d) => d.id)).toEqual(['doc-y']);
    expect(skipped.join(' ')).toContain('waits for a new extractor version or a new document');
  });

  it('(b) #959: doc X FAILED 1 attempt 20 min ago is NOT selected by elapsed time; it IS at a new extractor version', () => {
    const x = doc({
      id: 'doc-x',
      type: 'RHP',
      extractionStatus: 'FAILED',
      extractionError: withFailedVersion('extractor: parse error', EXTRACTOR_VERSION),
      retryCount: 1,
      updatedAt: new Date(now.getTime() - 20 * 60_000),
    });
    expect(selectPendingFilings('ipo-1', [x], twoStates, { fileExists: () => true, now }).pending).toEqual([]);
    const { pending } = selectPendingFilings('ipo-1', [x], twoStates, { fileExists: () => true, now, version: 'next-build' });
    expect(pending.map((d) => d.id)).toEqual(['doc-x']);
  });

  it('(c) a document at retryCount 10 / MANUAL_REVIEW at the current version is never selected', () => {
    const x = doc({
      id: 'doc-x',
      type: 'RHP',
      extractionStatus: 'MANUAL_REVIEW',
      extractionError: `${EXTRACTION_BLOCKED_ERROR}@${EXTRACTOR_VERSION}`,
      retryCount: MAX_EXTRACTION_ATTEMPTS,
    });
    const { pending, skipped } = selectPendingFilings('ipo-1', [x], twoStates, { fileExists: () => true, now });
    expect(pending).toHaveLength(0);
    expect(skipped[0]).toContain(EXTRACTION_BLOCKED_ERROR);
  });

  it('(g) a document MANUAL_REVIEW at an OLDER version is selected again, resetting to retryCount 1', async () => {
    const x = doc({
      id: 'doc-x',
      type: 'RHP',
      extractionStatus: 'MANUAL_REVIEW',
      extractionError: `${EXTRACTION_BLOCKED_ERROR}@old-version`,
      retryCount: MAX_EXTRACTION_ATTEMPTS,
    });
    const { pending } = selectPendingFilings('ipo-1', [x], twoStates, { fileExists: () => true, now });
    expect(pending.map((d) => d.id)).toEqual(['doc-x']);

    const d = deps({ loadDocuments: vi.fn(async () => [x]) });
    await processPendingFilings(IPO, d);
    expect(d.setDocumentExtractionState).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-x', status: 'IN_PROGRESS', retryCount: 1 })
    );
  });

  it('one document backing off does NOT block an unrelated sibling document of the same IPO', () => {
    // Regression pin for MAJOR-A: before the fix, a shared per-IPO gate meant
    // ANY document's failure blocked every OTHER document belonging to the
    // same IPO. Two documents, one blocked, one not — both decided independently.
    const blocked = doc({
      id: 'doc-blocked',
      type: 'RHP',
      extractionStatus: 'MANUAL_REVIEW',
      extractionError: `${EXTRACTION_BLOCKED_ERROR}@${EXTRACTOR_VERSION}`,
      retryCount: MAX_EXTRACTION_ATTEMPTS,
    });
    const ok = doc({ id: 'doc-ok', type: 'PROSPECTUS', sha256: 'c'.repeat(64), extractionStatus: 'PENDING' });
    const { pending } = selectPendingFilings('ipo-1', [blocked, ok], twoStates, { fileExists: () => true, now });
    expect(pending.map((d) => d.id)).toEqual(['doc-ok']);
  });
});

describe('processPendingFilings — per-document retry bookkeeping (MAJOR-A)', () => {
  it('(d) success resets retryCount to 0 and clears the error', async () => {
    const d = deps({ loadDocuments: vi.fn(async () => [doc({ retryCount: 4 })]) });
    await processPendingFilings(IPO, d);
    expect(d.setDocumentExtractionState).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-1', status: 'COMPLETED', error: null, retryCount: 0 })
    );
  });

  it('#959: a failure after earlier attempts carries NO due time on the ledger, whatever the retryCount', async () => {
    const d = deps({
      loadDocuments: vi.fn(async () => [doc({ retryCount: 4 })]),
      runExtractor: vi.fn(() => ({ ok: false as const, error: 'boom' })),
    });
    await processPendingFilings(IPO, d);
    const eWrite = recordedSteps.flatMap((r) => r.writes).find((w) => w.stepId === 'E1') as { nextDueAt?: Date | null };
    expect(eWrite.nextDueAt).toBeNull();
    // Round 4: the IN_PROGRESS stamp writes retryCount 5 (4+1); the later
    // FAILED write carries no retryCount at all (unchanged from that stamp).
    expect(d.setDocumentExtractionState).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-1', status: 'IN_PROGRESS', retryCount: 5 })
    );
    const failedCall = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0].status === 'FAILED'
    );
    expect(failedCall[0]).not.toHaveProperty('retryCount');
  });

  it('(f) the 10th stamp (retryCount 9 -> 10) is recorded MANUAL_REVIEW with the version in the error', async () => {
    const d = deps({
      loadDocuments: vi.fn(async () => [doc({ retryCount: MAX_EXTRACTION_ATTEMPTS - 1 })]),
      runExtractor: vi.fn(() => ({ ok: false as const, error: 'boom' })),
    });
    await processPendingFilings(IPO, d);
    const expectedError = `${EXTRACTION_BLOCKED_ERROR} kind=deterministic last=extractor: boom @${EXTRACTOR_VERSION}`;
    expect(d.setDocumentExtractionState).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: 'doc-1',
        status: 'MANUAL_REVIEW',
        error: expectedError,
        retryCount: MAX_EXTRACTION_ATTEMPTS,
      })
    );
    const eWrites = recordedSteps.flatMap((r) => r.writes).filter((w) => w.stepId.startsWith('E'));
    for (const w of eWrites) expect((w as { error?: string }).error).toBe(expectedError);
  });

  it('a document already at the cap (MANUAL_REVIEW at the current version) is blocked before spawning at all', async () => {
    const d = deps({
      loadDocuments: vi.fn(async () => [
        doc({
          extractionStatus: 'MANUAL_REVIEW',
          extractionError: `${EXTRACTION_BLOCKED_ERROR}@${EXTRACTOR_VERSION}`,
          retryCount: MAX_EXTRACTION_ATTEMPTS,
        }),
      ]),
    });
    const result = await processPendingFilings(IPO, d);
    expect(result.spawned).toBe(0);
    expect(d.runExtractor).not.toHaveBeenCalled();
  });
});

describe('processPendingFilings — the W-45 disagreement failure path (round 4)', () => {
  it('(d) a W-45 refusal is FAILED (not MANUAL_REVIEW), with retryCount unchanged from the extract-time stamp', async () => {
    // decidePairedPersist only refuses outright (proceed:false) when the two
    // documents cannot be compared at all — an ordinary numeric disagreement
    // instead proceeds with the metric withheld (see the withholding test
    // above). No comparable unit is the refusal path this test exercises.
    const withRevenue = (revenue: number, unit: string | null) =>
      ({
        doc_type: 'RHP',
        extraction_status: 'OK',
        unit,
        fiscal_years: [2024],
        fields: {
          revenue_by_fy: {
            value: { '2024': revenue },
            page: 1,
            check: { name: 'revenue_year_series', passed: true, detail: 'ok' },
          },
        },
      }) as unknown as FilingExtraction;

    const d = deps({
      loadDocuments: vi.fn(async () => [
        doc({ id: 'doc-ad', type: 'PRICE_BAND_AD', sha256: 'b'.repeat(64) }),
        doc({ id: 'doc-rhp', type: 'RHP' }),
      ]),
      loadStates: vi.fn(async () => [
        { id: 's1', docType: 'PRICE_BAND_AD', documentId: 'doc-ad', extractedAt: null, extractorVersion: null },
        { id: 's2', docType: 'RHP', documentId: 'doc-rhp', extractedAt: null, extractorVersion: null },
      ]),
      runExtractor: vi.fn(({ docType }) => ({
        ok: true as const,
        extraction: withRevenue(docType === 'RHP' ? 1000 : 10, null),
      })),
    });

    await processPendingFilings(IPO, d);

    const calls = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls;
    const failedCalls = calls.filter((c) => c[0].status === 'FAILED');
    expect(failedCalls).toHaveLength(2);
    for (const call of failedCalls) {
      expect(call[0].error).toContain('w45_disagreement');
      expect(call[0]).not.toHaveProperty('retryCount');
    }

    // #959: never re-selected by elapsed time; selected again at a new extractor version.
    const failedDoc = doc({
      id: 'doc-ad',
      type: 'PRICE_BAND_AD',
      sha256: 'b'.repeat(64),
      extractionStatus: 'FAILED',
      extractionError: failedCalls[0][0].error,
      retryCount: 1,
      updatedAt: new Date(Date.now() - 30 * 24 * 60 * 60_000),
    });
    expect(selectPendingFilings('ipo-1', [failedDoc], [], { fileExists: () => true }).pending).toEqual([]);
    const { pending } = selectPendingFilings('ipo-1', [failedDoc], [], { fileExists: () => true, version: 'next-build' });
    expect(pending.map((x) => x.id)).toEqual(['doc-ad']);
  });
});

// ------------------------------------------------------- MAJOR-1: spawn cap

describe('processPendingFilings — the per-cycle spawn budget (MAJOR-1)', () => {
  const FIVE_DOCS = Array.from({ length: 5 }, (_, i) => doc({ id: `doc-${i}`, sha256: SHA }));
  const FIVE_STATES = FIVE_DOCS.map((d) => ({
    id: `state-${d.id}`,
    docType: 'RHP',
    documentId: d.id,
    extractedAt: null,
    extractorVersion: null,
  }));

  it('5 pending docs with a budget of 3 spawn exactly 3 and leave 2 as skipped_budget', async () => {
    const budget = { remaining: 3 };
    const d = deps({
      loadDocuments: vi.fn(async () => FIVE_DOCS),
      loadStates: vi.fn(async () => FIVE_STATES),
      spawnBudget: budget,
    });

    const result = await processPendingFilings(IPO, d);

    expect(result.spawned).toBe(3);
    expect(result.skippedBudget).toBe(2);
    expect(d.runExtractor).toHaveBeenCalledTimes(3);
    expect(budget.remaining).toBe(0);
    expect(result.skipped.join(' ')).toContain('spawn budget exhausted');
  });

  it('a budget already at zero spawns nothing for this IPO, and (F5) never loads its documents', async () => {
    const budget = { remaining: 0 };
    const d = deps({
      loadDocuments: vi.fn(async () => FIVE_DOCS),
      loadStates: vi.fn(async () => FIVE_STATES),
      spawnBudget: budget,
      // W-168: the anchor budget must ALSO be exhausted for the F5
      // skip-the-load optimization to fire — an anchor budget still open
      // (or unconfigured/unbounded) means there is still anchor work this
      // IPO's documents might contain, so the load must proceed.
      anchorSpawnBudget: { remaining: 0 },
    });

    const result = await processPendingFilings(IPO, d);

    expect(result.spawned).toBe(0);
    // F5: the budget is exhausted BEFORE this IPO's documents are even
    // loaded, so there is no document count left to report — the earlier
    // behaviour (loading all 5, then reporting skippedBudget=5) cost two DB
    // round trips for data that was thrown away unread.
    expect(result.skippedBudget).toBe(0);
    expect(d.runExtractor).not.toHaveBeenCalled();
    expect(d.loadDocuments).not.toHaveBeenCalled();
    expect(d.loadStates).not.toHaveBeenCalled();
  });

  it('with no spawnBudget dep at all (unset), behaviour is unbounded — existing callers are unaffected', async () => {
    const d = deps({
      loadDocuments: vi.fn(async () => FIVE_DOCS),
      loadStates: vi.fn(async () => FIVE_STATES),
    });
    const result = await processPendingFilings(IPO, d);
    expect(result.spawned).toBe(5);
    expect(result.skippedBudget).toBe(0);
  });
});

// -------------------------------------------------- F3: extraction deadline

describe('processPendingFilings — the per-document extraction deadline (F3)', () => {
  const FIVE_DOCS = Array.from({ length: 5 }, (_, i) => doc({ id: `doc-${i}`, sha256: SHA }));
  const FIVE_STATES = FIVE_DOCS.map((d) => ({
    id: `state-${d.id}`,
    docType: 'RHP',
    documentId: d.id,
    extractedAt: null,
    extractorVersion: null,
  }));

  it('stops spawning once the deadline is reached BEFORE a new spawn, never interrupting one in flight', async () => {
    // Clock advances by 1 tick per read; deadlineMs=2 means: doc 0 checked at
    // t=0 (spawns), doc 1 checked at t=1 (spawns), doc 2 checked at t=2 -> at
    // the deadline, stop before spawning it (and every doc after it).
    let t = -1;
    const now = () => {
      t++;
      return t;
    };
    const d = deps({
      loadDocuments: vi.fn(async () => FIVE_DOCS),
      loadStates: vi.fn(async () => FIVE_STATES),
      deadlineMs: 2,
      now,
    });

    const result = await processPendingFilings(IPO, d);

    expect(d.runExtractor).toHaveBeenCalledTimes(2);
    expect(result.spawned).toBe(2);
    expect(result.skippedBudget).toBe(3);
    expect(result.skipped.join(' ')).toContain('extraction deadline reached');
  });

  it('with no deadlineMs set, all pending documents are spawned (existing callers unaffected)', async () => {
    const d = deps({
      loadDocuments: vi.fn(async () => FIVE_DOCS),
      loadStates: vi.fn(async () => FIVE_STATES),
    });
    const result = await processPendingFilings(IPO, d);
    expect(result.spawned).toBe(5);
    expect(result.skippedBudget).toBe(0);
  });
});

/**
 * F3 static invariant: extraction MUST never outlive the lock that protects it
 * from a second overlapping cycle.
 *
 * OD-55 changed what the worst case IS, and that is the whole point of these
 * tests now. There is no per-document budget to multiply by the spawn count
 * any more; the document job reads ONE document at a time and the only bound
 * on that read is the hung-process ceiling. So the worst case is
 * `ceiling + anchor pass + slack`, and the danger this test exists to catch is
 * the opposite of the old one: a lock TTL left at its pre-OD-55 value (45 min)
 * while a document is now allowed to run for two hours would expire MID-READ,
 * letting a second cycle start on the same document.
 */
describe('F3 — extraction cannot outlive the extraction lock', () => {
  it('HUNG_PROCESS_CEILING_MS + anchor sidecar + 60s < FILING_EXTRACTION_LOCK_TTL_MS', async () => {
    const { FILING_EXTRACTION_LOCK_TTL_MS } = await import('../../../src/services/document-cycle.js');
    const { DEFAULT_ANCHOR_MAX_SPAWNS_PER_CYCLE } = await import('../../../src/services/filing-auto-persist.js');
    const { SIDECAR_TIMEOUT_MS } = await import('../../../src/scrapers/anchor-investors-scraper.js');
    // W-168: the anchor pass runs AFTER the filing pass, on its OWN budget —
    // its worst case (every anchor spawn taking the full sidecar timeout)
    // ADDS to the filing worst case rather than sharing it, so the lock TTL
    // must cover both passes back to back, not just the filing one.
    const worstCaseMs =
      HUNG_PROCESS_CEILING_MS_REAL +
      DEFAULT_ANCHOR_MAX_SPAWNS_PER_CYCLE * SIDECAR_TIMEOUT_MS +
      60_000;
    expect(worstCaseMs).toBeLessThan(FILING_EXTRACTION_LOCK_TTL_MS);
  });

  // OD-55, the regression this pair of constants exists to prevent: the lock
  // TTL must be DERIVED from the ceiling, never a literal that someone forgot
  // to raise when the ceiling moved. A hand-typed 45-min TTL against a 2-hour
  // ceiling passes no test that only checks "TTL > some old product" — so
  // assert the derivation itself, and assert it is strictly bigger than the
  // ceiling it must outlast.
  it('FILING_EXTRACTION_LOCK_TTL_MS is derived from the ceiling, not a literal that can go stale', async () => {
    const { FILING_EXTRACTION_LOCK_TTL_MS } = await import('../../../src/services/document-cycle.js');
    expect(FILING_EXTRACTION_LOCK_TTL_MS).toBe(
      HUNG_PROCESS_CEILING_MS_REAL + ANCHOR_PASS_RESERVE_MS_REAL + 60_000
    );
    expect(FILING_EXTRACTION_LOCK_TTL_MS).toBeGreaterThan(HUNG_PROCESS_CEILING_MS_REAL);
  });

  // The child half must fire BEFORE the external supervisor's ceiling, or the
  // parent never gets to write the envelope naming the unread pages: the
  // outer kill wins the race and the only record is the supervisor's own line.
  it('the child spawn timeout fires strictly before the external ceiling', () => {
    expect(CHILD_HUNG_CEILING_MS_REAL).toBeLessThan(HUNG_PROCESS_CEILING_MS_REAL);
  });

  // W-168 round 2 (HOLE 1): the test above only ever checked the DEFAULT
  // anchor budget — an operator raising ANCHOR_MAX_SPAWNS_PER_CYCLE past what
  // the lock TTL can absorb was invisible to it. Assert the FUNCTION'S
  // clamped output instead of a re-typed worst-case literal, with the env
  // set high enough (8) that an unclamped read would blow the TTL.
  it('anchorMaxSpawnsPerCycle() clamps a too-high ANCHOR_MAX_SPAWNS_PER_CYCLE so the combined worst case still fits the lock TTL', async () => {
    const { FILING_EXTRACTION_LOCK_TTL_MS } = await import('../../../src/services/document-cycle.js');
    const { anchorMaxSpawnsPerCycle, maxAnchorSpawnsWithinLockTtl } = await import(
      '../../../src/services/filing-auto-persist.js'
    );
    const { SIDECAR_TIMEOUT_MS } = await import('../../../src/scrapers/anchor-investors-scraper.js');

    process.env.ANCHOR_MAX_SPAWNS_PER_CYCLE = '8';
    try {
      // 8 unclamped would be 30min (filing) + 8*120s (16min) + 1min = 47min,
      // OVER the 45-min TTL — proving the raw env value alone is unsafe.
      const requestedWorstCaseMs =
        HUNG_PROCESS_CEILING_MS_REAL + 8 * SIDECAR_TIMEOUT_MS + 60_000;
      expect(requestedWorstCaseMs).toBeGreaterThan(FILING_EXTRACTION_LOCK_TTL_MS);

      const clamped = anchorMaxSpawnsPerCycle();
      expect(clamped).toBe(maxAnchorSpawnsWithinLockTtl(SIDECAR_TIMEOUT_MS));
      expect(clamped).toBeLessThan(8);

      const actualWorstCaseMs =
        HUNG_PROCESS_CEILING_MS_REAL + clamped * SIDECAR_TIMEOUT_MS + 60_000;
      expect(actualWorstCaseMs).toBeLessThan(FILING_EXTRACTION_LOCK_TTL_MS);
    } finally {
      delete process.env.ANCHOR_MAX_SPAWNS_PER_CYCLE;
    }
  });
});

// --------------------------------------------------- MINOR-1: python binary

describe('defaultExtractorRunner — python binary resolution', () => {
  beforeEach(() => {
    spawnSyncMock.mockReset();
    delete process.env.PYTHON_BIN;
  });

  it('an ENOENT on the first spawn retries once with python3', () => {
    spawnSyncMock
      .mockReturnValueOnce({ error: Object.assign(new Error('not found'), { code: 'ENOENT' }) })
      .mockReturnValueOnce({ status: 0, stdout: JSON.stringify({ doc_type: 'RHP', fields: {} }), stderr: '' });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(spawnSyncMock).toHaveBeenCalledTimes(2);
    expect(spawnSyncMock.mock.calls[0][0]).toBe('python');
    expect(spawnSyncMock.mock.calls[1][0]).toBe('python3');
    expect(result.ok).toBe(true);
  });

  it('honours PYTHON_BIN when set, with no retry needed', () => {
    process.env.PYTHON_BIN = 'python3.11';
    spawnSyncMock.mockReturnValueOnce({ status: 0, stdout: JSON.stringify({ doc_type: 'RHP', fields: {} }), stderr: '' });

    defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
    expect(spawnSyncMock.mock.calls[0][0]).toBe('python3.11');
  });

  // W-111 round 2: an ENOENT on an EXPLICITLY-set PYTHON_BIN (the deploy-
  // managed venv path — deploy-linux.sh) must NOT silently fall back to
  // system python3 — that is the exact drift this venv exists to prevent
  // (W-112). Only the unset/default-'python' path gets the python3 retry.
  it('does NOT retry with python3 on ENOENT when PYTHON_BIN is explicitly set (no silent fallback to system python)', () => {
    process.env.PYTHON_BIN = '/var/www/ipodhan/shared/venv/prod/bin/python';
    spawnSyncMock.mockReturnValueOnce({
      error: Object.assign(new Error('not found'), { code: 'ENOENT' }),
    });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
    expect(spawnSyncMock.mock.calls[0][0]).toBe('/var/www/ipodhan/shared/venv/prod/bin/python');
    expect(result.ok).toBe(false);
  });

  // W-111 round 3: PYTHON_BIN set but EMPTY (or whitespace-only) must be
  // treated exactly like unset — `??` only falls back on null/undefined, so
  // an empty string would otherwise become the literal spawn binary name
  // (immediate ENOENT on a name no shell resolves) instead of going
  // straight to 'python'.
  it('treats an empty PYTHON_BIN the same as unset — spawns "python" directly, not an empty binary name', () => {
    process.env.PYTHON_BIN = '';
    spawnSyncMock.mockReturnValueOnce({ status: 0, stdout: JSON.stringify({ doc_type: 'RHP', fields: {} }), stderr: '' });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
    expect(spawnSyncMock.mock.calls[0][0]).toBe('python');
    expect(result.ok).toBe(true);
  });

  it('treats a whitespace-only PYTHON_BIN the same as unset', () => {
    process.env.PYTHON_BIN = '   ';
    spawnSyncMock.mockReturnValueOnce({ status: 0, stdout: JSON.stringify({ doc_type: 'RHP', fields: {} }), stderr: '' });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
    expect(spawnSyncMock.mock.calls[0][0]).toBe('python');
    expect(result.ok).toBe(true);
  });

  // W-129 review: the net-worth/magnitude plausibility checks in the python
  // extractor only run when --issue-size is on the command line — wire it.
  it('appends --issue-size with the integer rupee value when issueSizeRupees is a finite positive number', () => {
    spawnSyncMock.mockReturnValueOnce({ status: 0, stdout: JSON.stringify({ doc_type: 'RHP', fields: {} }), stderr: '' });

    defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false, issueSizeRupees: 451104000 });

    const args = spawnSyncMock.mock.calls[0][1] as string[];
    const idx = args.indexOf('--issue-size');
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe('451104000');
  });

  it.each([null, undefined, 0, NaN])(
    'omits --issue-size when issueSizeRupees is %s',
    (value) => {
      spawnSyncMock.mockReturnValueOnce({ status: 0, stdout: JSON.stringify({ doc_type: 'RHP', fields: {} }), stderr: '' });

      defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false, issueSizeRupees: value as never });

      const args = spawnSyncMock.mock.calls[0][1] as string[];
      expect(args).not.toContain('--issue-size');
    }
  );
});

describe('defaultExtractorRunner — W-178 nice-wrapped spawn on Linux', () => {
  beforeEach(() => {
    spawnSyncMock.mockReset();
    delete process.env.PYTHON_BIN;
    lowPrioritySpawnMock.mockImplementation((bin: string, args: string[]) => ({
      bin: 'nice',
      args: ['-n', '10', bin, ...args],
    }));
  });

  afterEach(() => {
    lowPrioritySpawnMock.mockImplementation((bin: string, args: string[]) => ({ bin, args }));
  });

  it("prefixes the actual spawn with 'nice -n <level>' when withLowPriority wraps it (forced linux + nice on PATH)", () => {
    spawnSyncMock.mockReturnValueOnce({ status: 0, stdout: JSON.stringify({ doc_type: 'RHP', fields: {} }), stderr: '' });

    defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(lowPrioritySpawnMock).toHaveBeenCalledWith('python', expect.arrayContaining(['x.pdf']));
    expect(spawnSyncMock.mock.calls[0][0]).toBe('nice');
    const args = spawnSyncMock.mock.calls[0][1] as string[];
    expect(args[0]).toBe('-n');
    expect(args[1]).toBe('10');
    expect(args[2]).toBe('python');
  });

  it('remaps a nice-wrapped ENOENT (exit 127, "No such file or directory") back to the python3 retry', () => {
    spawnSyncMock
      .mockReturnValueOnce({ status: 127, stdout: '', stderr: "nice: 'python': No such file or directory" })
      .mockReturnValueOnce({ status: 0, stdout: JSON.stringify({ doc_type: 'RHP', fields: {} }), stderr: '' });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(spawnSyncMock).toHaveBeenCalledTimes(2);
    expect(spawnSyncMock.mock.calls[1][0]).toBe('nice');
    expect((spawnSyncMock.mock.calls[1][1] as string[])[2]).toBe('python3');
    expect(result.ok).toBe(true);
  });

  it('does not remap an ordinary exit 127 that is unrelated to a missing binary', () => {
    spawnSyncMock.mockReturnValueOnce({ status: 127, stdout: '', stderr: 'some unrelated script failure' });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    // No ENOENT synthesized -> no python3 retry, ordinary non-fatal failure.
    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
  });

  it('W-178 round 2 MINOR-1: does not remap exit 127 that mentions the bin + "No such file or directory" but has no "nice:" prefix', () => {
    // A genuine python-side FileNotFoundError traceback that happens to
    // mention 'python' and the exact phrase the old (looser) regex matched
    // on — no GNU-coreutils 'nice: ' line, so this is NOT a nice-exec
    // failure and must not be misclassified as a missing-binary ENOENT.
    spawnSyncMock.mockReturnValueOnce({
      status: 127,
      stdout: '',
      stderr:
        'Traceback (most recent call last):\n  File "python", line 1\nFileNotFoundError: [Errno 2] No such file or directory: \'some.pdf\'',
    });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    // No ENOENT synthesized -> no python3 retry.
    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
  });

  it('returns the plain (unwrapped) spawn when withLowPriority is a no-op (e.g. non-linux)', () => {
    lowPrioritySpawnMock.mockImplementation((bin: string, args: string[]) => ({ bin, args }));
    spawnSyncMock.mockReturnValueOnce({ status: 0, stdout: JSON.stringify({ doc_type: 'RHP', fields: {} }), stderr: '' });

    defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(spawnSyncMock.mock.calls[0][0]).toBe('python');
  });
});

// ------------------------------------------------------------------- W-142
/**
 * W-142 — the anchor allocation report through the AUTOMATIC door.
 *
 * Root cause (proven by the RED test above): `selectPendingFilings` dropped
 * every `ANCHOR_ALLOCATION_REPORT` as "not an extractable doc type", so the 7
 * SME + 7 MAINBOARD anchor rows on production could only ever reach the
 * database through a human running `scripts/persist-filing.ts`. These tests
 * pin the routing (anchor goes to the ANCHOR runner, never to
 * `extract_filing.py`), the SME flag gate, and the outcome map — the part that
 * decides what a human sees on `documents.extraction_status` afterwards.
 */
const anchorDoc = (o: Partial<CandidateDocument> = {}): CandidateDocument =>
  doc({ id: 'anchor-1', type: 'ANCHOR_ALLOCATION_REPORT', ...o });

const anchorSummary = (o: Record<string, unknown> = {}) =>
  ({
    written: 1,
    investorsWritten: 12,
    totals: { shares: 100, amountCrore: 5, count: 12 },
    checks: [],
    notCheckable: [],
    refusedReason: null,
    refusedKind: null,
    lowConfidenceNames: [],
    skippedBlankNames: 0,
    applied: true,
    ...o,
  }) as never;

function anchorDeps(overrides: Partial<AutoPersistDeps> = {}): AutoPersistDeps {
  return deps({
    loadDocuments: vi.fn(async () => [anchorDoc()]),
    loadStates: vi.fn(async () => [
      {
        id: 'state-anchor',
        docType: 'ANCHOR_ALLOCATION_REPORT',
        documentId: 'anchor-1',
        extractedAt: null,
        extractorVersion: null,
      },
    ]) as never,
    runAnchorPersist: vi.fn(async () => ({
      kind: 'persisted' as const,
      reason: null,
      summary: anchorSummary(),
    })),
    ...overrides,
  });
}

const stateCalls = (d: AutoPersistDeps) =>
  (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);

describe('W-142 — anchor allocation reports are selected by the automatic door', () => {
  it('lists ANCHOR_ALLOCATION_REPORT as an auto-persist doc type but NOT as an extract_filing.py type', () => {
    // The distinction is load-bearing: adding it to EXTRACTABLE_DOC_TYPES would
    // spawn a python extractor that answers "unknown doc type".
    expect(AUTO_PERSIST_DOC_TYPES).toContain(ANCHOR_DOC_TYPE);
    expect(EXTRACTABLE_DOC_TYPES as readonly string[]).not.toContain(ANCHOR_DOC_TYPE);
  });

  it('routes an anchor document to the anchor runner and never to the filing extractor', async () => {
    const d = anchorDeps();
    const r = await processPendingFilings(IPO, d);

    expect(d.runExtractor).not.toHaveBeenCalled();
    expect(d.runAnchorPersist).toHaveBeenCalledWith(
      expect.objectContaining({ ipoId: 'ipo-1', companyName: IPO.companyName })
    );
    expect(d.persistFiling).not.toHaveBeenCalled();
    expect(r.persisted).toBe(1);
    expect(r.spawned).toBe(1);
  });

  it('leaves the anchor document PENDING (skipped, never mis-routed) when no anchor runner is wired', async () => {
    const d = anchorDeps({ runAnchorPersist: undefined });
    const r = await processPendingFilings(IPO, d);

    expect(d.runExtractor).not.toHaveBeenCalled();
    expect(r.persisted).toBe(0);
    expect(r.skipped.join(' ')).toContain('no anchor runner wired');
  });

  it('gates an SME anchor behind ENABLE_SME_FILING_AUTO_PERSIST like every other SME filing', async () => {
    const smeIpo = { ...IPO, segment: 'SME' };

    MOCK_FEATURE_FLAGS.ENABLE_SME_FILING_AUTO_PERSIST = false;
    const off = anchorDeps();
    const rOff = await processPendingFilings(smeIpo, off);
    expect(off.runAnchorPersist).not.toHaveBeenCalled();
    expect(rOff.spawned).toBe(0);

    MOCK_FEATURE_FLAGS.ENABLE_SME_FILING_AUTO_PERSIST = true;
    const on = anchorDeps();
    const rOn = await processPendingFilings(smeIpo, on);
    expect(on.runAnchorPersist).toHaveBeenCalledTimes(1);
    expect(rOn.persisted).toBe(1);
  });

  // W-168: this used to assert the anchor drew from the SHARED filing budget
  // (the bug the live evidence exposed — three failing anchors ate the
  // cycle's whole `DEFAULT_MAX_SPAWNS_PER_CYCLE`). It now has its OWN budget.
  it('does NOT consume the shared filing spawn budget — it has its own', async () => {
    const spawnBudget = { remaining: 1 };
    const d = anchorDeps({ spawnBudget });
    await processPendingFilings(IPO, d);
    expect(spawnBudget.remaining).toBe(1);
  });

  it('consumes its OWN anchorSpawnBudget, separate from the filing spawnBudget', async () => {
    const spawnBudget = { remaining: 3 };
    const anchorSpawnBudget = { remaining: 1 };
    const d = anchorDeps({ spawnBudget, anchorSpawnBudget });
    const r = await processPendingFilings(IPO, d);
    expect(anchorSpawnBudget.remaining).toBe(0);
    expect(spawnBudget.remaining).toBe(3);
    expect(r.anchorsSpawned).toBe(1);
    expect(r.anchorsConsidered).toBe(1);
    expect(r.anchorsPersisted).toBe(1);
  });

  it('3 failing anchors do not reduce the filing spawn budget or block a filing document', async () => {
    const spawnBudget = { remaining: 3 };
    const anchorSpawnBudget = { remaining: 3 };
    const d = anchorDeps({
      spawnBudget,
      anchorSpawnBudget,
      loadDocuments: vi.fn(async () => [
        doc({ id: 'rhp-1' }),
        anchorDoc({ id: 'anchor-a', sha256: 'a'.repeat(64) }),
        anchorDoc({ id: 'anchor-b', sha256: 'b'.repeat(64) }),
        anchorDoc({ id: 'anchor-c', sha256: 'c'.repeat(64) }),
      ]),
      loadStates: vi.fn(async () => [
        { id: 'state-1', docType: 'RHP', documentId: 'rhp-1', extractedAt: null, extractorVersion: null },
        { id: 'state-anchor', docType: 'ANCHOR_ALLOCATION_REPORT', documentId: null, extractedAt: null, extractorVersion: null },
      ]) as never,
      runAnchorPersist: vi.fn(async () => ({
        kind: 'failed' as const,
        reason: 'anchor: only 0 investor rows could be read from the anchor report',
      })),
    });
    const r = await processPendingFilings(IPO, d);

    expect(spawnBudget.remaining).toBe(2); // one RHP spawn only — the filing budget never saw the anchors
    expect(anchorSpawnBudget.remaining).toBe(0); // all 3 anchor attempts
    expect(r.anchorsSpawned).toBe(3);
    expect(r.spawned).toBe(4); // 1 filing + 3 anchor — `spawned` stays the combined total
    expect(d.persistFiling).toHaveBeenCalledTimes(1);
  });

  // W-168 round 2 (HOLE 2): the anchor pass runs AFTER the filing pass
  // WITHIN one IPO call, so a per-cycle deadline that already elapsed during
  // filing extraction must not silently no-op the anchor pass — it has to
  // show up the SAME way a filing-side deadline skip does.
  it('a deadline already passed before the anchor pass records skippedBudget + a skip reason, never a silent no-op', async () => {
    const d = anchorDeps({
      deadlineMs: 1000,
      now: () => 2000, // already past the deadline before the anchor pass runs
    });
    const r = await processPendingFilings(IPO, d);

    expect(d.runAnchorPersist).not.toHaveBeenCalled();
    expect(r.persisted).toBe(0);
    expect(r.skippedBudget).toBe(1);
    expect(r.skipped.join(' ')).toContain('anchor document(s) left PENDING — extraction deadline reached');
  });
});

describe('W-168 — deterministic anchor parser refusals escalate faster than a transient failure', () => {
  const parseFailedReason = 'anchor: no bid price could be derived from the investor rows';

  it('a FIRST parse_failed refusal is FAILED with the ordinary backoff, not MANUAL_REVIEW yet', async () => {
    const d = anchorDeps({
      runAnchorPersist: vi.fn(async () => ({
        kind: 'failed' as const,
        reason: parseFailedReason,
        deterministic: true,
      })),
    });
    const r = await processPendingFilings(IPO, d);

    const call = stateCalls(d).find((c) => c.status === 'FAILED');
    expect(call).toBeDefined();
    expect(call.error).toContain('no bid price could be derived');
    expect(stateCalls(d).some((c) => c.status === 'MANUAL_REVIEW')).toBe(false);
    expect(r.anchorsManualReview).toBe(0);
    expect(r.anchorsFailed).toBe(1);
  });

  it('the SECOND identical parse_failed refusal on the SAME sha becomes MANUAL_REVIEW, stamped with the version', async () => {
    // The document row as it stands after the first failure: FAILED, with the
    // `<reason> @id:<kind>:<sha16>` this module stamps on a first occurrence.
    const previouslyFailed = anchorDoc({
      extractionStatus: 'FAILED',
      // #959: failed at an OLDER extractor build — the version change is what
      // admits it; the same refusal again at the new build is the second strike.
      extractionError: withFailedVersion(`${parseFailedReason} @id:parse_failed:${SHA.slice(0, 16)}`, 'extract_filing.py@old-build'),
      retryCount: 1,
      updatedAt: new Date(0),
    });
    const d = anchorDeps({
      loadDocuments: vi.fn(async () => [previouslyFailed]),
      runAnchorPersist: vi.fn(async () => ({
        kind: 'failed' as const,
        reason: parseFailedReason,
        deterministic: true,
      })),
    });
    const r = await processPendingFilings(IPO, d);

    const call = stateCalls(d).find((c) => c.status === 'MANUAL_REVIEW');
    expect(call).toBeDefined();
    expect(call.error).toContain('no bid price could be derived');
    expect(call.error).toContain(EXTRACTOR_VERSION);
    expect(stateCalls(d).some((c) => c.status === 'FAILED')).toBe(false);
    expect(r.anchorsManualReview).toBe(1);
  });

  it('a DIFFERENT sha resets the count — treated as a fresh first occurrence, not escalated', async () => {
    const previouslyFailed = anchorDoc({
      extractionStatus: 'FAILED',
      // Stamped against an OLD sha (the file was re-fetched with new bytes) —
      // #959: new bytes on the row are a new document, which is what admits it.
      extractionError: withFailedVersion(
        `${parseFailedReason} @id:parse_failed:${'f'.repeat(16)}`,
        EXTRACTOR_VERSION,
        'f'.repeat(64)
      ),
      retryCount: 1,
      sha256: SHA,
      updatedAt: new Date(0),
    });
    const d = anchorDeps({
      loadDocuments: vi.fn(async () => [previouslyFailed]),
      runAnchorPersist: vi.fn(async () => ({
        kind: 'failed' as const,
        reason: parseFailedReason,
        deterministic: true,
      })),
    });
    const r = await processPendingFilings(IPO, d);

    expect(stateCalls(d).some((c) => c.status === 'MANUAL_REVIEW')).toBe(false);
    const call = stateCalls(d).find((c) => c.status === 'FAILED');
    expect(call.error).toContain(`@id:parse_failed:${SHA.slice(0, 16)}`);
    expect(r.anchorsFailed).toBe(1);
  });

  // W-168 round 2 (HOLE 3): identity is (kind, sha) — NOT the reason text —
  // so cosmetic OCR variation between two runs (different wording/rounding
  // for the SAME structural refusal) cannot defeat the 2-strike rule.
  it('an OCR-noise variation in the reason text does NOT defeat the 2-strike rule — identity is (kind, sha)', async () => {
    const firstRunReason = 'anchor: no bid price could be derived from the investor rows';
    const secondRunReasonWithNoise = 'anchor: no bid price could be derived from the investor  rows'; // extra space, OCR noise
    const previouslyFailed = anchorDoc({
      extractionStatus: 'FAILED',
      extractionError: withFailedVersion(`${firstRunReason} @id:parse_failed:${SHA.slice(0, 16)}`, 'extract_filing.py@old-build'),
      retryCount: 1,
      updatedAt: new Date(0),
    });
    const d = anchorDeps({
      loadDocuments: vi.fn(async () => [previouslyFailed]),
      runAnchorPersist: vi.fn(async () => ({
        kind: 'failed' as const,
        reason: secondRunReasonWithNoise,
        deterministic: true,
        sourceKind: 'parse_failed' as const,
      })),
    });
    const r = await processPendingFilings(IPO, d);

    const call = stateCalls(d).find((c) => c.status === 'MANUAL_REVIEW');
    expect(call).toBeDefined();
    expect(stateCalls(d).some((c) => c.status === 'FAILED')).toBe(false);
    expect(r.anchorsManualReview).toBe(1);
  });

  it('a timeout/OOM (hard_failure) keeps its OWN >=24h-floor path, never the 2-strike MANUAL_REVIEW path', async () => {
    const d = anchorDeps({
      runAnchorPersist: vi.fn(async () => ({
        kind: 'hard_failure' as const,
        reason: 'anchor: anchor sidecar timed out after 120000ms',
      })),
    });
    const r = await processPendingFilings(IPO, d);

    const call = stateCalls(d).find((c) => c.status === 'FAILED');
    expect(call.error).toContain(HARD_FAILURE_MARKER);
    expect(stateCalls(d).some((c) => c.status === 'MANUAL_REVIEW')).toBe(false);
    expect(r.anchorsFailed).toBe(1);
  });
});

describe('W-142 — the outcome map written to documents.extraction_status', () => {
  it('persisted -> COMPLETED, retry counter reset, fetch state stamped, caches invalidated', async () => {
    const d = anchorDeps();
    await processPendingFilings(IPO, d);

    expect(stateCalls(d)).toContainEqual(
      expect.objectContaining({ documentId: 'anchor-1', status: 'COMPLETED', retryCount: 0 })
    );
    expect(d.setFetchStateExtracted).toHaveBeenCalledWith(
      expect.objectContaining({ stateId: 'state-anchor', extractorVersion: EXTRACTOR_VERSION })
    );
    // J1 must still run for an anchor-only cycle — it persists inside the
    // extract loop, not in the filing persist loop.
    expect(d.invalidateCaches).toHaveBeenCalledTimes(1);
    expect(recordedSteps.flatMap((s) => s.writes).map((w) => w.stepId)).toContain('J1');
  });

  it('garbled-name floor refusal -> MANUAL_REVIEW with the reason, not FAILED and not silent', async () => {
    const reason =
      'anchor: anchor write refused: 6 of 12 investor names are unreadable (> 30% floor)';
    const d = anchorDeps({
      runAnchorPersist: vi.fn(async () => ({ kind: 'manual_review' as const, reason })),
    });
    const r = await processPendingFilings(IPO, d);

    const call = stateCalls(d).find((c) => c.status === 'MANUAL_REVIEW');
    expect(call).toBeDefined();
    expect(call.error).toContain('unreadable');
    expect(stateCalls(d).some((c) => c.status === 'FAILED')).toBe(false);
    expect(r.failed).toBe(1);
    // The refusal is visible in the ledger as the anchor step, blocked.
    const h3 = recordedSteps.flatMap((s) => s.writes).filter((w) => w.stepId === 'H3');
    expect(h3.length).toBeGreaterThan(0);
  });

  it('W-178c round 2: a busy (box-lock) outcome reverts a PENDING anchor document to PENDING and refunds both spawn budgets', async () => {
    const spawnBudget = { remaining: 3 };
    const anchorSpawnBudget = { remaining: 2 };
    const d = anchorDeps({
      spawnBudget,
      anchorSpawnBudget,
      runAnchorPersist: vi.fn(async () => ({
        kind: 'busy' as const,
        reason: 'anchor: anchor sidecar skipped this cycle: another extractor holds the box lock (W-178c)',
      })),
    });
    const r = await processPendingFilings(IPO, d);

    expect(r.failed).toBe(0);
    expect(r.spawned).toBe(0);
    expect(r.anchorsSpawned).toBe(0);
    expect(r.skipped.some((s) => s.includes('box lock (W-178c)'))).toBe(true);
    expect(stateCalls(d).some((c) => c.status === 'FAILED')).toBe(false);
    expect(stateCalls(d).some((c) => c.status === 'MANUAL_REVIEW')).toBe(false);
    const pendingCall = stateCalls(d).find((c) => c.status === 'PENDING');
    expect(pendingCall).toBeDefined();
    expect(pendingCall.retryCount).toBe(0);
    expect(pendingCall).not.toHaveProperty('error');
    // Both the shared and anchor-specific per-cycle spawn budgets are
    // refunded — a contended cycle must not burn either budget on an
    // attempt that never actually ran.
    expect(spawnBudget.remaining).toBe(3);
    expect(anchorSpawnBudget.remaining).toBe(2);
  });

  it('W-178c round 2: a busy outcome on a MANUAL_REVIEW-revived anchor row returns it to its prior parked state, not PENDING', async () => {
    // Encoded at an OLDER version than EXTRACTOR_VERSION, same reasoning as
    // the filing-loop MANUAL_REVIEW-revival test above.
    const parkedError = withBlockedVersion('anchor: operator flagged for manual check', 'old-version');
    const d = anchorDeps({
      loadDocuments: vi.fn(async () => [
        anchorDoc({ extractionStatus: 'MANUAL_REVIEW', retryCount: 10, extractionError: parkedError }),
      ]),
      runAnchorPersist: vi.fn(async () => ({
        kind: 'busy' as const,
        reason: 'anchor: anchor sidecar skipped this cycle: another extractor holds the box lock (W-178c)',
      })),
    });
    const r = await processPendingFilings(IPO, d);

    expect(r.failed).toBe(0);
    expect(stateCalls(d).some((c) => c.status === 'PENDING')).toBe(false);
    const manualReviewCall = stateCalls(d).find((c) => c.status === 'MANUAL_REVIEW');
    expect(manualReviewCall).toBeDefined();
    expect(manualReviewCall).toMatchObject({ documentId: 'anchor-1', retryCount: 10 });
    expect(manualReviewCall).not.toHaveProperty('error');
  });

  it("W-178c round 3 (MAJOR-1): a busy outcome restores the anchor row's ORIGINAL updatedAt, not a fresh stamp", async () => {
    const originalUpdatedAt = new Date('2026-01-01T00:00:00.000Z');
    const d = anchorDeps({
      loadDocuments: vi.fn(async () => [
        anchorDoc({
          extractionStatus: 'FAILED',
          retryCount: 5,
          updatedAt: originalUpdatedAt,
          extractionError: withFailedVersion('anchor: boom', 'extract_filing.py@old-build'),
        }),
      ]),
      runAnchorPersist: vi.fn(async () => ({
        kind: 'busy' as const,
        reason: 'anchor: anchor sidecar skipped this cycle: another extractor holds the box lock (W-178c)',
      })),
    });
    await processPendingFilings(IPO, d);

    const revertCall = stateCalls(d).find((c) => c.status === 'FAILED');
    expect(revertCall).toBeDefined();
    expect(revertCall.updatedAt).toBe(originalUpdatedAt);
    expect(revertCall).toMatchObject({ documentId: 'anchor-1', retryCount: 5 });
  });

  it('W-178c round 3 (MINOR-4): a busy outcome restores doc.retryCount in place, not just in the write payload', async () => {
    const candidate = anchorDoc({ retryCount: 3 });
    const d = anchorDeps({
      loadDocuments: vi.fn(async () => [candidate]),
      runAnchorPersist: vi.fn(async () => ({
        kind: 'busy' as const,
        reason: 'anchor: anchor sidecar skipped this cycle: another extractor holds the box lock (W-178c)',
      })),
    });
    await processPendingFilings(IPO, d);

    // The filing-loop busy branch restores `doc.retryCount` on the shared
    // object (not only in the DB-write payload) so a later re-read of the
    // SAME object within this cycle sees the pre-attempt value — the anchor
    // branch must do the same.
    expect(candidate.retryCount).toBe(3);
  });

  it('W-178c round 3 (MAJOR-2): a busy outcome on the FIRST anchor candidate ends the anchor pass for this cycle — the second is never spawned', async () => {
    const runAnchorPersist = vi.fn(async () => ({
      kind: 'busy' as const,
      reason: 'anchor: anchor sidecar skipped this cycle: another extractor holds the box lock (W-178c)',
    }));
    const anchorSpawnBudget = { remaining: 5 };
    const d = anchorDeps({
      anchorSpawnBudget,
      loadDocuments: vi.fn(async () => [
        anchorDoc({ id: 'anchor-1' }),
        anchorDoc({ id: 'anchor-2' }),
      ]),
      runAnchorPersist,
    });

    const r = await processPendingFilings(IPO, d);

    expect(runAnchorPersist).toHaveBeenCalledTimes(1);
    expect(r.anchorsSpawned).toBe(0);
    expect(anchorSpawnBudget.remaining).toBe(5);
  });

  it('empty pages (W-139 shape) -> MANUAL_REVIEW naming the OCR heuristic, never an endless retry', async () => {
    const d = anchorDeps({
      runAnchorPersist: vi.fn(async () => ({
        kind: 'manual_review' as const,
        reason: 'anchor: no text and OCR heuristic did not fire',
      })),
    });
    await processPendingFilings(IPO, d);

    const call = stateCalls(d).find((c) => c.status === 'MANUAL_REVIEW');
    expect(call.error).toContain('no text and OCR heuristic did not fire');
  });

  it('memory ceiling -> FAILED carrying the W-137 hard-failure marker', async () => {
    const d = anchorDeps({
      runAnchorPersist: vi.fn(async () => ({
        kind: 'hard_failure' as const,
        reason: 'anchor: anchor sidecar memory abort (exit 3)',
      })),
    });
    await processPendingFilings(IPO, d);

    const call = stateCalls(d).find((c) => c.status === 'FAILED');
    expect(call).toBeDefined();
    expect(call.error).toContain(HARD_FAILURE_MARKER);
  });

  it('an ordinary refusal (arithmetic gate) -> FAILED with the ordinary backoff, no hard-failure marker', async () => {
    const d = anchorDeps({
      runAnchorPersist: vi.fn(async () => ({
        kind: 'failed' as const,
        reason: 'anchor: shares x price does not equal the printed total',
      })),
    });
    await processPendingFilings(IPO, d);

    const call = stateCalls(d).find((c) => c.status === 'FAILED');
    expect(call.error).toContain('shares x price');
    expect(call.error).not.toContain(HARD_FAILURE_MARKER);
  });

  it('a throwing anchor runner is FAILED, never an unhandled rejection out of the cycle', async () => {
    const d = anchorDeps({
      runAnchorPersist: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    const r = await processPendingFilings(IPO, d);
    expect(r.failed).toBe(1);
    expect(
      stateCalls(d).some((c) => c.status === 'FAILED' && String(c.error).includes('boom'))
    ).toBe(true);
  });

  // OD-55 left the anchor sidecar's own 120s cap alone — it removed the
  // per-document budget for FILINGS, not for a small allocation letter. The
  // bound it now has to sit inside is the ceiling.
  it('keeps the anchor sidecar timeout inside the ceiling the lock TTL is sized on', async () => {
    const { SIDECAR_TIMEOUT_MS } = await import('../../../src/scrapers/anchor-investors-scraper.js');
    expect(SIDECAR_TIMEOUT_MS).toBeLessThanOrEqual(HUNG_PROCESS_CEILING_MS_REAL);
  });
});

// ------------------------------------------------- W-142 round-2 findings

describe('W-142 round 2 — MAJOR-1: the door pins the row it selected', () => {
  it('passes the SELECTED document id and its verified store path to the anchor runner', async () => {
    const d = anchorDeps();
    await processPendingFilings(IPO, d);

    const call = (d.runAnchorPersist as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.document.documentId).toBe('anchor-1');
    expect(call.document.pdfPath).toBe(
      documentPath('ipo-1', 'ANCHOR_ALLOCATION_REPORT', SHA, 'C:/store')
    );
  });

  it('with two active anchor rows, each run pins its own row — the stamp cannot land on the other', async () => {
    const d = anchorDeps({
      loadDocuments: vi.fn(async () => [
        anchorDoc({ id: 'anchor-old', sha256: 'b'.repeat(64) }),
        anchorDoc({ id: 'anchor-new' }),
      ]),
    });
    await processPendingFilings(IPO, d);

    const pinned = (d.runAnchorPersist as ReturnType<typeof vi.fn>).mock.calls.map(
      (c) => c[0].document.documentId
    );
    expect(pinned).toEqual(['anchor-old', 'anchor-new']);
    // Each COMPLETED stamp names the row that was actually extracted.
    const completed = stateCalls(d)
      .filter((c) => c.status === 'COMPLETED')
      .map((c) => c.documentId);
    expect(completed.sort()).toEqual(['anchor-new', 'anchor-old']);
  });
});

describe('W-142 round 2 — MINOR-1: an anchor MANUAL_REVIEW carries the extractor version', () => {
  it('stamps @version so a future extractor bump revives the row instead of parking it forever', async () => {
    const d = anchorDeps({
      runAnchorPersist: vi.fn(async () => ({
        kind: 'manual_review' as const,
        reason: 'anchor: 6 of 12 investor names are unreadable',
      })),
    });
    await processPendingFilings(IPO, d);

    const call = stateCalls(d).find((c) => c.status === 'MANUAL_REVIEW');
    expect(call.error).toContain(EXTRACTOR_VERSION);
    // The gate must READ that version back: same version blocks, a bump revives.
    expect(parseBlockedVersion(call.error)).toBe(EXTRACTOR_VERSION);
    expect(
      documentExtractionBlocked(
        { extractionStatus: 'MANUAL_REVIEW', extractionError: call.error, retryCount: 1, updatedAt: null },
        EXTRACTOR_VERSION
      ).blocked
    ).toBe(true);
    expect(
      documentExtractionBlocked(
        { extractionStatus: 'MANUAL_REVIEW', extractionError: call.error, retryCount: 1, updatedAt: null },
        'extract_filing.py@2099-01-01'
      ).blocked
    ).toBe(false);
  });

  it('keeps the version suffix even when the reason would overflow the error column', () => {
    const stamped = withBlockedVersion('x'.repeat(5000), EXTRACTOR_VERSION);
    expect(stamped.length).toBeLessThanOrEqual(1000);
    expect(parseBlockedVersion(stamped)).toBe(EXTRACTOR_VERSION);
  });

  it('still reads the original blocked_after_10_attempts encoding', () => {
    expect(parseBlockedVersion(`${EXTRACTION_BLOCKED_ERROR}@v1`)).toBe('v1');
    expect(parseBlockedVersion('an operator note with no version')).toBeNull();
  });
});

describe('W-142 round 2 — MINOR-2: blank-name rows are published, never silently dropped', () => {
  it('COMPLETES the document and warns with the skipped count', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const d = anchorDeps({
      runAnchorPersist: vi.fn(async () => ({
        kind: 'persisted' as const,
        reason: null,
        summary: anchorSummary({ investorsWritten: 4, skippedBlankNames: 2 }),
      })),
    });
    await processPendingFilings(IPO, d);

    expect(stateCalls(d)).toContainEqual(
      expect.objectContaining({ documentId: 'anchor-1', status: 'COMPLETED' })
    );
    const warned = warn.mock.calls.find(
      (c) => (c[0] as { skippedBlankNames?: number })?.skippedBlankNames === 2
    );
    expect(warned).toBeDefined();
    warn.mockRestore();
  });
});

// ---------------------------------------------- extraction-timeout backoff (staging incident, ESDS RHP)
//
// Observed on staging: a 21.9 MB RHP timed out at EXTRACT_TIMEOUT_MS (10 min),
// spawnSync itself returned `result.error` with code ETIMEDOUT (not a
// status-null/signal-killed result), so `defaultExtractorRunner`'s early
// `if (result.error) return { ok: false, error: ... }` branch fired WITHOUT
// ever setting `hardFailure` — the timeout was retried on every eligible
// cycle forever, never earning the 24h hard-failure floor a document that
// cannot finish in 10 min twice needs.

describe('extraction timeout — staging incident regression (ESDS Software, ipo af03ab82)', () => {
  const now = new Date('2026-09-06T15:56:17Z');

  it('(a) a FAILED row, retryCount 5, updated 20 min ago, ETIMEDOUT error — blocked (#959: until the version changes)', () => {
    const twentyMinAgo = new Date(now.getTime() - 20 * 60_000);
    const gate = documentExtractionBlocked(
      {
        extractionStatus: 'FAILED',
        retryCount: 5,
        updatedAt: twentyMinAgo,
        extractionError: withFailedVersion('extractor: spawn failed: spawnSync nice ETIMEDOUT', EXTRACTOR_VERSION),
      },
      EXTRACTOR_VERSION
    );
    expect(gate.blocked).toBe(true);
  });

  it('(b) a timeout failure through processPendingFilings writes FAILED with retryCount = prev+1, never left IN_PROGRESS', async () => {
    const d = deps({
      loadDocuments: vi.fn(async () => [
        // #959: failed at an OLDER extractor build, so the version change makes
        // it eligible again — the scenario under test is "eligible again, then times out".
        doc({
          retryCount: 4,
          extractionStatus: 'FAILED',
          extractionError: withFailedVersion('extractor: boom', 'extract_filing.py@old-build'),
          updatedAt: new Date(Date.now() - 3 * 60 * 60_000),
        }),
      ]),
      runExtractor: vi.fn(() => ({
        ok: false as const,
        error: 'spawn failed: spawnSync nice ETIMEDOUT',
        hardFailure: true,
      })),
    });
    await processPendingFilings(IPO, d);

    const calls = (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(calls).toContainEqual(
      expect.objectContaining({ documentId: 'doc-1', status: 'IN_PROGRESS', retryCount: 5 })
    );
    const finalCall = calls[calls.length - 1];
    expect(finalCall.status).toBe('FAILED');
    expect(finalCall.status).not.toBe('IN_PROGRESS');
    // retryCount is intentionally omitted on the FAILED write (unchanged from
    // the IN_PROGRESS stamp) — asserting its absence pins that it is never
    // silently reset or left off by accident in a way that would re-derive
    // a smaller value downstream.
    expect(finalCall).not.toHaveProperty('retryCount');
  });

  it('(c) defaultExtractorRunner classifies a spawnSync ETIMEDOUT result as a hard failure', () => {
    spawnSyncMock.mockReset();
    delete process.env.PYTHON_BIN;
    spawnSyncMock.mockReturnValueOnce({
      error: Object.assign(new Error('spawnSync nice ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    });

    const result = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });

    expect(result.ok).toBe(false);
    expect((result as { hardFailure?: boolean }).hardFailure).toBe(true);
    expect((result as { error: string }).error).toContain('ETIMEDOUT');
  });

  it('(c) two consecutive ETIMEDOUT hard failures block the document until the version changes (#959) — it will not finish on the third try either', () => {
    const rawError = 'extractor: spawn failed: spawnSync nice ETIMEDOUT';
    const eightDaysAgo = new Date(now.getTime() - 8 * 24 * 60 * 60_000);
    const afterFirst = markHardFailure(null, rawError, undefined, undefined, eightDaysAgo);
    const afterSecond = markHardFailure(afterFirst, rawError);
    expect(afterSecond).toBe(`${HARD_FAILURE_MARKER}:2@${eightDaysAgo.getTime()}:${rawError}`);

    // #959 round 3: two hang-limit kills reach the count cap (2) -> parked until a new version, whatever the age.
    const row = { extractionStatus: 'FAILED', retryCount: 5, updatedAt: now, extractionError: withFailedVersion(afterSecond, EXTRACTOR_VERSION) };
    expect(documentExtractionBlocked(row, EXTRACTOR_VERSION)).toMatchObject({ blocked: true, park: true });
    expect(documentExtractionBlocked(row, 'next-build').blocked).toBe(false);
  });

  it('(d) "left IN_PROGRESS" is logged ONLY for a row whose status was IN_PROGRESS before this cycle\'s stamp — never for a FAILED row', () => {
    const warn = vi.spyOn(logger, 'warn');
    const states = [{ docType: 'RHP', documentId: 'doc-x', extractedAt: null, extractorVersion: null }];

    // A FAILED row, backoff already elapsed — eligible for selection, but it
    // was never left IN_PROGRESS, so the recovery-warning must not fire.
    const failedRow = doc({
      id: 'doc-x',
      extractionStatus: 'FAILED',
      retryCount: 1,
      updatedAt: new Date(now.getTime() - 20 * 60_000),
    });
    selectPendingFilings('ipo-1', [failedRow], states, { fileExists: () => true, now });
    expect(
      warn.mock.calls.some((c) => String(c[1] ?? '').includes('left IN_PROGRESS by an earlier run'))
    ).toBe(false);

    // A genuinely crash-recovered IN_PROGRESS row, backoff elapsed — the
    // recovery warning IS expected here.
    const inProgressRow = doc({
      id: 'doc-x',
      extractionStatus: 'IN_PROGRESS',
      retryCount: 1,
      updatedAt: new Date(now.getTime() - 20 * 60_000),
    });
    selectPendingFilings('ipo-1', [inProgressRow], states, { fileExists: () => true, now });
    expect(
      warn.mock.calls.some((c) => String(c[1] ?? '').includes('left IN_PROGRESS by an earlier run'))
    ).toBe(true);

    warn.mockRestore();
  });
});

// ------------------------------------------- OD-55: an incomplete read must be re-read
//
// Tier B review of PR #652 found this, and it defeated the whole slice: the
// extractor now NAMES the pages a stopped read missed, and then the caller
// marked the document COMPLETED anyway. `selectPendingFilings`'s `alreadyDone`
// gate skips a COMPLETED document at the same EXTRACTOR_VERSION forever, and
// bumping EXTRACTOR_VERSION is forbidden (it revives all 24 blocked documents).
// So the named pages were guaranteed never to be read again — a signal with no
// consumer, which is worse than no signal: the ledger row asserts the pages are
// re-readable while the gate ensures they are not.
//
// Class: every doc_type, both segments, both slots, and every row the pipeline
// writes after this — any document whose envelope carries INCOMPLETE_PAGES.
describe('OD-55 — a document whose read was stopped is left re-readable, not marked COMPLETED', () => {
  const incomplete = (): FilingExtraction =>
    ({
      ...extraction(),
      extraction_status: 'INCOMPLETE_PAGES',
      unread_pages: [
        { page: 412, reason: 'ceiling_reached' },
        { page: 413, reason: 'ceiling_reached' },
      ],
    }) as never;

  it('does NOT stamp COMPLETED when pages were never read', async () => {
    const d = deps({ runExtractor: vi.fn(() => ({ ok: true as const, extraction: incomplete() })) });
    await processPendingFilings(IPO, d);

    const completed = stateCalls(d).filter((c) => c.status === 'COMPLETED');
    expect(completed).toHaveLength(0);
  });

  it('still PERSISTS the pages it did read — the partial read is kept, not discarded', async () => {
    const d = deps({ runExtractor: vi.fn(() => ({ ok: true as const, extraction: incomplete() })) });
    const r = await processPendingFilings(IPO, d);

    // The whole reason the extractor swallows the interrupt: ~45 minutes of
    // recovered pages must not be thrown away. Rows reach the persister.
    expect(d.persistFiling).toHaveBeenCalledTimes(1);
    expect(r.persisted).toBe(1);
  });

  it('leaves the document eligible for a later cycle, with the unread pages named in the error', async () => {
    const d = deps({ runExtractor: vi.fn(() => ({ ok: true as const, extraction: incomplete() })) });
    await processPendingFilings(IPO, d);

    const last = stateCalls(d).at(-1);
    // Identities, never a count (signal-ownership.md R1): the stamp a human or
    // a later pass reads must say WHICH pages are missing.
    expect(String(last.error)).toContain('412');
    expect(String(last.error)).toContain('413');
    expect(String(last.error)).toContain('ceiling_reached');
  });

  it('does not double-count the attempt — retryCount is the one already stamped at IN_PROGRESS', async () => {
    // The trap this closes, found by the Tier B review of the first fix and
    // reproduced before fixing: `doc.retryCount` is ALREADY incremented when
    // the IN_PROGRESS stamp is written (`doc.retryCount = newRetryCount`), and
    // every other failure site in this file therefore either omits the key or
    // passes that value unchanged. Adding `+ 1` here made a fresh document
    // report retryCount 2 on its FIRST attempt, burning the 10-attempt budget
    // in 5 cycles. An assertion of `> 0` passed while being wrong — which is
    // why this asserts the exact number.
    const d = deps({ runExtractor: vi.fn(() => ({ ok: true as const, extraction: incomplete() })) });
    await processPendingFilings(IPO, d);

    const inProgress = stateCalls(d).find((c) => c.status === 'IN_PROGRESS');
    const last = stateCalls(d).at(-1);
    expect(inProgress.retryCount).toBe(1);
    expect(last.status).toBe('FAILED');
    // The SAME count, not one more: the attempt was counted once, at the stamp.
    expect(last.retryCount ?? inProgress.retryCount).toBe(1);
  });

  it('parks as MANUAL_REVIEW at MAX_EXTRACTION_ATTEMPTS instead of retrying forever', async () => {
    // The second half of the same review finding: the first fix wrote
    // `status: 'FAILED'` unconditionally and never called `classifyFailure`,
    // so `documentExtractionBlocked` — which has no attempt cap of its own for
    // a FAILED row — would back the document off on a capped 6h/24h cadence
    // FOREVER. A page that can never be read would be retried until the end of
    // time. Going through classifyFailure is what makes the parking real.
    const d = deps({
      loadDocuments: vi.fn(async () => [doc({ retryCount: MAX_EXTRACTION_ATTEMPTS - 1 })]),
      runExtractor: vi.fn(() => ({ ok: true as const, extraction: incomplete() })),
    });
    await processPendingFilings(IPO, d);

    const last = stateCalls(d).at(-1);
    expect(last.status).toBe('MANUAL_REVIEW');
    expect(String(last.error)).toContain(EXTRACTION_BLOCKED_ERROR);
  });

  it('still reports FAILED, not MANUAL_REVIEW, while attempts remain', async () => {
    // Positive control on the parking: a change that parked on every
    // incomplete read would pass the test above and take a document out of
    // service on its first ceiling trip.
    const d = deps({ runExtractor: vi.fn(() => ({ ok: true as const, extraction: incomplete() })) });
    await processPendingFilings(IPO, d);
    expect(stateCalls(d).at(-1).status).toBe('FAILED');
  });

  it('a COMPLETE read is still stamped COMPLETED — the guard fires only on a stopped read', async () => {
    // Positive control. A change that left every document re-readable would
    // pass all four tests above and re-extract the entire corpus every cycle.
    const d = deps();
    await processPendingFilings(IPO, d);
    expect(stateCalls(d).some((c) => c.status === 'COMPLETED' && c.retryCount === 0)).toBe(true);
  });
});

// ------------------------------------------------------ item 9 (OD-90): corrigendum suggestions

const corrDoc = (o: Partial<CandidateDocument> = {}): CandidateDocument =>
  doc({ id: 'corr-1', type: 'CORRIGENDUM', sha256: 'c'.repeat(64), ...o });

function corrDeps(overrides: Partial<AutoPersistDeps> = {}): AutoPersistDeps {
  return deps({
    loadDocuments: vi.fn(async () => [corrDoc()]),
    loadStates: vi.fn(async () => []) as never,
    runCorrigendumSuggestions: vi.fn(async () => ({ parsed: 1, inserted: 1, duplicates: 0, ids: ['s-1'] })),
    ...overrides,
  });
}

describe('item 9 (OD-90) — a stored corrigendum is read into admin suggestions, never extracted', () => {
  it('CORRIGENDUM is on the one extractable list, so it is no longer admitted NOT_EXTRACTABLE', () => {
    expect(AUTO_PERSIST_DOC_TYPES).toContain('CORRIGENDUM');
    expect(resolveAdmissionExtractionStatus('CORRIGENDUM')).toBe('PENDING');
    expect(EXTRACTABLE_DOC_TYPES as readonly string[]).not.toContain('CORRIGENDUM');
  });

  it('routes the corrigendum to the suggestion runner, never to the filing extractor or persister', async () => {
    const d = corrDeps();
    const r = await processPendingFilings(IPO, d);
    expect(d.runExtractor).not.toHaveBeenCalled();
    expect(d.persistFiling).not.toHaveBeenCalled();
    expect(d.runCorrigendumSuggestions).toHaveBeenCalledWith(
      expect.objectContaining({ ipoId: 'ipo-1', documentId: 'corr-1' })
    );
    expect(r.corrigendaRead).toBe(1);
    expect(r.corrigendumSuggestions).toBe(1);
    expect(stateCalls(d)).toContainEqual(expect.objectContaining({ documentId: 'corr-1', status: 'COMPLETED' }));
  });

  it('reads a corrigendum once: a COMPLETED one is not selected again (no timer, OD-33)', async () => {
    const d = corrDeps({
      loadDocuments: vi.fn(async () => [corrDoc({ extractionStatus: 'COMPLETED', extractedAt: new Date() })]),
    });
    await processPendingFilings(IPO, d);
    expect(d.runCorrigendumSuggestions).not.toHaveBeenCalled();
  });

  it('stamps FAILED with the reader cause when reading fails', async () => {
    const d = corrDeps({ runCorrigendumSuggestions: vi.fn(async () => { throw new Error('PDF_PASSWORD_PROTECTED: x'); }) });
    const r = await processPendingFilings(IPO, d);
    expect(r.failed).toBe(1);
    expect(stateCalls(d)).toContainEqual(
      expect.objectContaining({ documentId: 'corr-1', status: 'FAILED', error: expect.stringContaining('PDF_PASSWORD_PROTECTED') })
    );
  });

  it('#151 round 3: a busy box (reader exit 75) leaves the corrigendum untouched and ends the pass - never FAILED', async () => {
    const d = corrDeps({
      loadDocuments: vi.fn(async () => [corrDoc(), corrDoc({ id: 'corr-2', sha256: 'd'.repeat(64) })]),
      runCorrigendumSuggestions: vi.fn(async () => { throw new CorrigendumReaderBusyError(); }),
    });
    const r = await processPendingFilings(IPO, d);
    expect(r.failed).toBe(0);
    expect(r.corrigendaRead).toBe(0);
    expect(d.runCorrigendumSuggestions).toHaveBeenCalledTimes(1);
    expect(stateCalls(d).filter((c) => String(c.documentId).startsWith('corr-'))).toEqual([]);
    expect(r.skipped).toContain('CORRIGENDUM: another extractor holds the box lock (W-178c)');
  });

  it('still reads an SME corrigendum while the SME extraction flag is off (suggestions write nothing)', async () => {
    MOCK_FEATURE_FLAGS.ENABLE_SME_FILING_AUTO_PERSIST = false;
    const d = corrDeps();
    await processPendingFilings({ ...IPO, segment: 'SME' }, d);
    expect(d.runCorrigendumSuggestions).toHaveBeenCalledTimes(1);
    expect(d.runExtractor).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------ #583: the block keeps its kind and cause

describe('#583 — spawn failures are classified, and the 10-attempt block keeps kind + last cause', () => {
  beforeEach(() => {
    spawnSyncMock.mockReset();
    delete process.env.PYTHON_BIN;
  });

  const spawnErr = (code: string) => ({
    status: null,
    signal: code === 'ETIMEDOUT' ? 'SIGTERM' : null,
    stdout: '',
    stderr: '',
    error: Object.assign(new Error(`spawnSync nice ${code}`), { code }),
  });

  it('a spawn ETIMEDOUT (the #583 shape) is transientKind spawn_timeout, still hard (24h floor)', () => {
    spawnSyncMock.mockReturnValueOnce(spawnErr('ETIMEDOUT'));
    const r = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });
    expect(r).toMatchObject({ ok: false, transientKind: 'spawn_timeout', hardFailure: true });
  });

  it('a spawn EAGAIN / ENOMEM / EMFILE is transientKind spawn_resource, not hard', () => {
    for (const code of ['EAGAIN', 'ENOMEM', 'EMFILE']) {
      spawnSyncMock.mockReturnValueOnce(spawnErr(code));
      const r = defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false });
      expect(r).toMatchObject({ ok: false, transientKind: 'spawn_resource', hardFailure: false });
    }
  });

  it('a missing explicit PYTHON_BIN (ENOENT) and an ordinary non-zero exit carry no transient kind', () => {
    process.env.PYTHON_BIN = '/opt/venv/bin/python';
    spawnSyncMock.mockReturnValueOnce(spawnErr('ENOENT'));
    expect((defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false }) as { transientKind?: string }).transientKind).toBeUndefined();
    delete process.env.PYTHON_BIN;
    spawnSyncMock.mockReturnValueOnce({ status: 1, stdout: '', stderr: 'Traceback: KeyError' });
    expect((defaultExtractorRunner({ pdfPath: 'x.pdf', docType: 'RHP', sme: false }) as { transientKind?: string }).transientKind).toBeUndefined();
  });

  it('the marker round-trips: kind and cause read back, the version still parses, and a legacy bare marker still parses', () => {
    const m = buildBlockedMarker('extract_filing.py@2026-09-26', 'transient:spawn_timeout', 'extractor: spawn failed:\n  spawnSync nice ETIMEDOUT');
    expect(m).toBe(`${EXTRACTION_BLOCKED_ERROR} kind=transient:spawn_timeout last=extractor: spawn failed: spawnSync nice ETIMEDOUT @extract_filing.py@2026-09-26`);
    expect(parseBlockedVersion(m)).toBe('extract_filing.py@2026-09-26');
    expect(parseBlockedMarker(m)).toEqual({ kind: 'transient:spawn_timeout', lastCause: 'extractor: spawn failed: spawnSync nice ETIMEDOUT' });
    expect(parseBlockedVersion(`${EXTRACTION_BLOCKED_ERROR}@extract_filing.py@2026-09-03`)).toBe('extract_filing.py@2026-09-03');
    expect(parseBlockedMarker(`${EXTRACTION_BLOCKED_ERROR}@extract_filing.py@2026-09-03`)).toBeNull();
  });

  it('a very long cause is truncated but the version suffix survives the 1000-char cap', () => {
    const m = buildBlockedMarker('v9', 'deterministic', 'x'.repeat(5000));
    expect(m.length).toBeLessThanOrEqual(1000);
    expect(parseBlockedVersion(m)).toBe('v9');
  });

  it('the version-change unblock still works on the new marker: blocked at the same version, eligible at a new one', () => {
    const now = new Date();
    const row = {
      extractionStatus: 'MANUAL_REVIEW',
      extractionError: buildBlockedMarker('v1', 'transient:sidecar_timeout', 'anchor: anchor sidecar timed out after 120000ms'),
      retryCount: 10,
      updatedAt: now,
    };
    expect(documentExtractionBlocked(row, 'v1', now).blocked).toBe(true);
    expect(documentExtractionBlocked(row, 'v2', now).blocked).toBe(false);
  });

  const atCeiling = () =>
    doc({
      extractionStatus: 'FAILED',
      retryCount: MAX_EXTRACTION_ATTEMPTS - 1,
      extractionError: 'extractor: spawn failed: spawnSync nice ETIMEDOUT',
      updatedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
    });

  it('filing path: a TRANSIENT failure on the 10th attempt is still blocked (no unbounded retry), with kind and cause kept', async () => {
    const d = deps({
      loadDocuments: vi.fn(async () => [atCeiling()]),
      runExtractor: vi.fn(() => ({
        ok: false as const,
        error: 'spawn failed: spawnSync nice ETIMEDOUT',
        hardFailure: true,
        transientKind: 'spawn_timeout' as const,
      })),
    });
    await processPendingFilings(IPO, d);
    const blocked = stateCalls(d).find((c) => c.status === 'MANUAL_REVIEW');
    expect(blocked).toBeDefined();
    expect(blocked.retryCount).toBe(MAX_EXTRACTION_ATTEMPTS);
    expect(parseBlockedMarker(blocked.error)).toEqual({
      kind: 'transient:spawn_timeout',
      lastCause: expect.stringContaining('spawnSync nice ETIMEDOUT'),
    });
    expect(parseBlockedVersion(blocked.error)).toBe(EXTRACTOR_VERSION);
  });

  it('filing path: a DETERMINISTIC failure on the 10th attempt is blocked with kind=deterministic and its cause', async () => {
    const d = deps({
      loadDocuments: vi.fn(async () => [atCeiling()]),
      runExtractor: vi.fn(() => ({ ok: false as const, error: 'extractor exited 1: KeyError', hardFailure: false })),
    });
    await processPendingFilings(IPO, d);
    const blocked = stateCalls(d).find((c) => c.status === 'MANUAL_REVIEW');
    expect(parseBlockedMarker(blocked?.error)).toEqual({ kind: 'deterministic', lastCause: 'extractor: extractor exited 1: KeyError' });
  });

  it('anchor path: a sidecar timeout on the 10th attempt is blocked with kind=transient:sidecar_timeout (NSE anchor report, staging 2026-09-18)', async () => {
    const d = anchorDeps({
      loadDocuments: vi.fn(async () => [
        anchorDoc({
          extractionStatus: 'FAILED',
          retryCount: MAX_EXTRACTION_ATTEMPTS - 1,
          extractionError: 'anchor: text sidecar failed: ONNXRuntimeError',
          updatedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
        }),
      ]),
      runAnchorPersist: vi.fn(async () => ({
        kind: 'failed' as const,
        reason: 'anchor: anchor sidecar timed out after 120000ms',
        transientKind: 'sidecar_timeout' as const,
      })),
    });
    const r = await processPendingFilings(IPO, d);
    const blocked = stateCalls(d).find((c) => c.status === 'MANUAL_REVIEW');
    expect(parseBlockedMarker(blocked?.error)).toEqual({
      kind: 'transient:sidecar_timeout',
      lastCause: 'anchor: anchor sidecar timed out after 120000ms',
    });
    expect(r.anchorsManualReview).toBe(1);
  });
});


// ------------------------------------------------ #771 round 3 review (MAJOR)
// (b) a version bump re-opens only the types whose extraction it changed;
// (a) never-read documents take the spawn budget before version re-reads.
describe('#771 r3 — re-read scope and never-read-first order', () => {
  const OLD = 'extract_filing.py@2026-09-26';
  const completedAt = (id: string, type: string) =>
    doc({ id, type, extractionStatus: 'COMPLETED', extractedAt: new Date('2026-09-26T10:00:00Z') as never });
  const stateAt = (id: string, type: string, v: string) =>
    ({ id: `s-${id}`, docType: type, documentId: id, extractedAt: null, extractorVersion: v });

  it('item 45: a price-band ad read at the previous version IS re-opened by the @2026-10-03 bump (item 44 OCR guards)', () => {
    const { pending } = selectPendingFilings(IPO.id, [completedAt('pba', 'PRICE_BAND_AD')],
      [stateAt('pba', 'PRICE_BAND_AD', OLD)], { fileExists: () => true, storeDir: 'C:/store' });
    expect(pending.map((d) => d.type)).toEqual(['PRICE_BAND_AD']);
    expect(REREAD_SINCE_DEFAULT).toBe(OLD);
  });

  it('item 45: a price-band ad already read at the current version is not re-opened again', () => {
    const { pending, skipped } = selectPendingFilings(IPO.id, [completedAt('pba', 'PRICE_BAND_AD')],
      [stateAt('pba', 'PRICE_BAND_AD', EXTRACTOR_VERSION)], { fileExists: () => true, storeDir: 'C:/store' });
    expect(pending).toHaveLength(0);
    expect(skipped[0]).toMatch(/already extracted/);
  });

  it('an RHP, DRHP or PROSPECTUS read at the previous version IS re-opened (the ratio reader changed)', () => {
    for (const type of ['RHP', 'DRHP', 'PROSPECTUS']) {
      const { pending } = selectPendingFilings(IPO.id, [completedAt('d', type)],
        [stateAt('d', type, OLD)], { fileExists: () => true, storeDir: 'C:/store' });
      expect(pending.map((d) => d.type)).toEqual([type]);
    }
  });

  it('a price-band ad read BEFORE the default floor is still re-opened (older bumps unchanged)', () => {
    const { pending } = selectPendingFilings(IPO.id, [completedAt('pba', 'PRICE_BAND_AD')],
      [stateAt('pba', 'PRICE_BAND_AD', 'extract_filing.py@2026-09-03')], { fileExists: () => true, storeDir: 'C:/store' });
    expect(pending).toHaveLength(1);
  });

  it('a document never read to COMPLETED is never-read; a COMPLETED one is not', () => {
    expect(isNeverRead(doc())).toBe(true);
    expect(isNeverRead(doc({ extractionStatus: 'FAILED' }))).toBe(true);
    expect(isNeverRead(completedAt('x', 'RHP'))).toBe(false);
  });

  const twoDocs = () => ({
    loadDocuments: vi.fn(async () => [completedAt('old-rhp', 'RHP'), doc({ id: 'new-drhp', type: 'DRHP' })]),
    loadStates: vi.fn(async () => [stateAt('old-rhp', 'RHP', OLD)]),
  });
  const spawnedTypes = (d: AutoPersistDeps) =>
    (d.runExtractor as ReturnType<typeof vi.fn>).mock.calls.map((c) => (c[0] as { docType: string }).docType);

  it("phase 'fresh' spawns only the never-read document and reports the re-read it held back", async () => {
    const d = deps({ ...twoDocs(), spawnBudget: { remaining: 3, phase: 'fresh' } });
    const r = await processPendingFilings(IPO, d);
    expect(spawnedTypes(d)).toEqual(['DRHP']);
    expect(r.rereadsDeferred).toBe(1);
  });

  // E-docs-never-retried: a document that failed at an older reader version is a retry, not a new document.
  const newAndFailed = () => ({
    loadDocuments: vi.fn(async () => [
      doc({ id: 'bad-rhp', extractionStatus: 'FAILED', extractionError: withFailedVersion('could not read', OLD) }),
      doc({ id: 'new-drhp', type: 'DRHP' }),
    ]),
    loadStates: vi.fn(async () => []),
  });

  it("phase 'rereads' retries a document that failed at an older reader version", async () => {
    const d = deps({ ...newAndFailed(), spawnBudget: { remaining: 3, phase: 'rereads' } });
    await processPendingFilings(IPO, d);
    expect(spawnedTypes(d)).toEqual(['RHP']);
  });

  it("phase 'fresh' reads the new document and holds the retry back", async () => {
    const d = deps({ ...newAndFailed(), spawnBudget: { remaining: 3, phase: 'fresh' } });
    const r = await processPendingFilings(IPO, d);
    expect(spawnedTypes(d)).toEqual(['DRHP']);
    expect(r.rereadsDeferred).toBe(1);
  });

  it("phase 'rereads' spawns only the version re-read", async () => {
    const d = deps({ ...twoDocs(), spawnBudget: { remaining: 3, phase: 'rereads' } });
    await processPendingFilings(IPO, d);
    expect(spawnedTypes(d)).toEqual(['RHP']);
  });

  it('finalsOnly re-reads the prospectus before an older draft and leaves the draft for later', async () => {
    const d = deps({
      loadDocuments: vi.fn(async () => [completedAt('d', 'DRHP'), completedAt('r', 'RHP')]),
      loadStates: vi.fn(async () => [stateAt('d', 'DRHP', OLD), stateAt('r', 'RHP', OLD)]),
      spawnBudget: { remaining: 1, phase: 'rereads', finalsOnly: true },
    });
    await processPendingFilings(IPO, d);
    expect(spawnedTypes(d)).toEqual(['RHP']);
  });

  it('finalsOnly reads a due price-band ad straight after its RHP, so the two are checked against each other', async () => {
    const docs = [completedAt('d', 'DRHP'), completedAt('a', 'PRICE_BAND_AD'), completedAt('r', 'RHP')];
    const d = deps({
      loadDocuments: vi.fn(async () => docs),
      loadStates: vi.fn(async () => [stateAt('d', 'DRHP', OLD), stateAt('a', 'PRICE_BAND_AD', OLD), stateAt('r', 'RHP', OLD)]),
      spawnBudget: { remaining: 3, phase: 'rereads', finalsOnly: true },
    });
    await processPendingFilings(IPO, d);
    expect(spawnedTypes(d)).toEqual(['RHP', 'PRICE_BAND_AD']);
  });

  const trio = () => ({
    loadDocuments: vi.fn(async () => [completedAt('d', 'DRHP'), completedAt('a', 'PRICE_BAND_AD'), completedAt('r', 'RHP')]),
    loadStates: vi.fn(async () => [stateAt('d', 'DRHP', OLD), stateAt('a', 'PRICE_BAND_AD', OLD), stateAt('r', 'RHP', OLD)]),
  });

  it('the one-slot reservation borrows a second slot so a due RHP and its ad are read in one call', async () => {
    const budget = { remaining: 1, phase: 'rereads' as const, finalsOnly: true, pairOverdraw: 2 };
    const d = deps({ ...trio(), spawnBudget: budget });
    await processPendingFilings(IPO, d);
    expect(spawnedTypes(d)).toEqual(['RHP', 'PRICE_BAND_AD']);
    expect(budget.remaining).toBe(-1);
  });

  it('with no second slot in the cycle the RHP is still read, alone', async () => {
    const d = deps({ ...trio(), spawnBudget: { remaining: 1, phase: 'rereads', finalsOnly: true, pairOverdraw: 0 } });
    await processPendingFilings(IPO, d);
    expect(spawnedTypes(d)).toEqual(['RHP']);
  });

  it('a re-read takes the prospectus first even when the draft is listed first', async () => {
    const d = deps({
      loadDocuments: vi.fn(async () => [completedAt('d', 'DRHP'), completedAt('r', 'RHP')]),
      loadStates: vi.fn(async () => [stateAt('d', 'DRHP', OLD), stateAt('r', 'RHP', OLD)]),
      spawnBudget: { remaining: 1, phase: 'rereads' },
    });
    await processPendingFilings(IPO, d);
    expect(spawnedTypes(d)).toEqual(['RHP']);
  });

  it('no phase, one slot: the never-read document gets it even when listed second', async () => {
    const d = deps({ ...twoDocs(), spawnBudget: { remaining: 1 } });
    const r = await processPendingFilings(IPO, d);
    expect(spawnedTypes(d)).toEqual(['DRHP']);
    expect(r.skippedBudget).toBe(1);
  });
});

// #1298 (reviewer N1): the relaunch clear must run BEFORE the persist, per document.
describe('processPendingFilings — relaunchClearBeforePersist runs before persistFiling (#1298)', () => {
  it('calls the clear with (ipoId, {id,type}, extraction) strictly before persistFiling', async () => {
    const order: string[] = [];
    const clear = vi.fn(async () => {
      order.push('clear');
      return null;
    });
    const persist = vi.fn(async () => {
      order.push('persist');
      return summary();
    });
    const d = deps({ relaunchClearBeforePersist: clear as never, persistFiling: persist as never });
    const r = await processPendingFilings(IPO, d);

    expect(order).toEqual(['clear', 'persist']);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(clear.mock.calls[0]).toMatchObject(['ipo-1', { id: 'doc-1', type: 'RHP' }, { doc_type: 'RHP' }]);
    expect(r.persisted).toBe(1);
  });

  it('an ordinary document (clear returns null) is still persisted; an absent hook changes nothing', async () => {
    const clear = vi.fn(async () => null);
    const withHook = deps({ relaunchClearBeforePersist: clear as never });
    expect((await processPendingFilings(IPO, withHook)).persisted).toBe(1);
    expect(withHook.persistFiling).toHaveBeenCalledTimes(1);

    const without = deps();
    expect((await processPendingFilings(IPO, without)).persisted).toBe(1);
  });

  it('a failing clear stops that document: persistFiling is not called and it is counted failed', async () => {
    const d = deps({
      relaunchClearBeforePersist: vi.fn(async () => {
        throw new Error('clear boom');
      }) as never,
    });
    const r = await processPendingFilings(IPO, d);
    expect(d.persistFiling).not.toHaveBeenCalled();
    expect(r.failed).toBe(1);
  });
});

// ------------------------------------------------ OD-155 round 2: a W-45 pair is read both or neither

describe('OD-155 round 2 — a readmitted W-45 pair is never persisted with one side missing', () => {
  const sha = (c: string) => c.repeat(64);
  const tag = (at: string) => classifyFailure(0, EXTRACTOR_VERSION, 'w45_disagreement: price band 100 vs 120', { sha256: sha(at) }).error;
  // AD has NEW bytes ('c'), refused at 'a'; the RHP is the unchanged counterpart refused at 'b'.
  const refusedPair = () => [
    doc({ id: 'doc-ad', type: 'PRICE_BAND_AD', sha256: sha('c'), extractionStatus: 'FAILED', retryCount: 1, extractionError: tag('a') }),
    doc({ id: 'doc-rhp', type: 'RHP', sha256: sha('b'), extractionStatus: 'FAILED', retryCount: 1, extractionError: tag('b') }),
  ];
  const pairDeps = (over: Partial<AutoPersistDeps> = {}) =>
    deps({
      loadDocuments: vi.fn(async () => refusedPair()),
      loadStates: vi.fn(async () => []),
      ...over,
    });
  const writesFor = (d: AutoPersistDeps, id: string) =>
    (d.setDocumentExtractionState as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as { documentId: string; status: string; error?: string }).filter((w) => w.documentId === id);

  it('happy path: both sides are extracted in the same run and persisted together', async () => {
    const d = pairDeps();
    const result = await processPendingFilings(IPO, d);
    expect(d.runExtractor).toHaveBeenCalledTimes(2);
    expect(result.persisted).toBe(2);
    expect(d.persistFiling).toHaveBeenCalledTimes(2);
  });

  it('one side cut by the spawn budget: NEITHER is extracted or persisted', async () => {
    const d = pairDeps({ spawnBudget: { remaining: 1 } });
    const result = await processPendingFilings(IPO, d);
    expect(d.runExtractor).not.toHaveBeenCalled();
    expect(d.persistFiling).not.toHaveBeenCalled();
    expect(d.setDocumentExtractionState).not.toHaveBeenCalled();
    expect(result.persisted).toBe(0);
  });

  it('the changed side fails extraction: the counterpart is restored to its W-45 hold, not persisted unchecked', async () => {
    const d = pairDeps({
      runExtractor: vi.fn(({ docType }) => (docType === 'PRICE_BAND_AD' ? { ok: false as const, error: 'extractor exited 1: boom' } : { ok: true as const, extraction: extraction() })),
    });
    const result = await processPendingFilings(IPO, d);
    expect(d.persistFiling).not.toHaveBeenCalled();
    expect(result.persisted).toBe(0);
    const rhp = writesFor(d, 'doc-rhp');
    expect(rhp[rhp.length - 1]).toMatchObject({ status: 'FAILED', error: tag('b') });
    // the failed changed side is re-tagged as a W-45 hold at its current bytes so a later byte change re-pairs
    const ad = writesFor(d, 'doc-ad');
    expect(ad[ad.length - 1].status).toBe('FAILED');
    expect(ad[ad.length - 1].error).toMatch(/^w45_disagreement:/);
  });

  it('the counterpart fails extraction: the changed side is restored (still re-admittable), not persisted unchecked', async () => {
    const d = pairDeps({
      runExtractor: vi.fn(({ docType }) => (docType === 'RHP' ? { ok: false as const, error: 'extractor exited 1: boom' } : { ok: true as const, extraction: extraction() })),
    });
    await processPendingFilings(IPO, d);
    expect(d.persistFiling).not.toHaveBeenCalled();
    const ad = writesFor(d, 'doc-ad');
    expect(ad[ad.length - 1]).toMatchObject({ status: 'FAILED', error: tag('a') });
  });

  it('the changed side is readable but its partner has no stored file: the lone file is held, not persisted', async () => {
    const d = pairDeps({ fileExists: (p: string) => !p.includes('bbbbbbbb') });
    await processPendingFilings(IPO, d);
    expect(d.runExtractor).not.toHaveBeenCalled();
    expect(d.persistFiling).not.toHaveBeenCalled();
  });

  it('a refusal with no failed-at sha (null failedSha) readmits nothing', () => {
    const untagged = [
      doc({ id: 'doc-ad', type: 'PRICE_BAND_AD', sha256: sha('c'), extractionStatus: 'FAILED', extractionError: 'w45_disagreement: price band 100 vs 120' }),
      doc({ id: 'doc-rhp', type: 'RHP', sha256: sha('b'), extractionStatus: 'FAILED', extractionError: 'w45_disagreement: price band 100 vs 120' }),
    ];
    const g = w45PairGroup(untagged);
    expect(g.changed.size).toBe(0);
    expect(g.counterparts.size).toBe(0);
  });
});

describe('selectPendingFilings — a field switch turned on since the read (OD-302)', () => {
  const read = (readSwitches: string | null) =>
    selectPendingFilings(
      'ipo-1',
      [doc({ extractionStatus: 'COMPLETED', extractedAt: new Date() })],
      [{ docType: 'RHP', documentId: 'doc-1', extractedAt: new Date(), extractorVersion: EXTRACTOR_VERSION, readSwitches }],
      { fileExists: () => true, version: EXTRACTOR_VERSION }
    ).pending;

  it('reads the document again, and not once the receipt names every switch', () => {
    vi.stubEnv('DEPLOY_SLOT', 'staging');
    try {
      expect(read(null)).toHaveLength(1);
      expect(read(switchesReadWith('RHP'))).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

// OD-358: the reader's per-field answers are saved with a completed read, and only then.
describe('processPendingFilings keeps the reader answers (OD-358)', () => {
  const answered = (): FilingExtraction => ({
    ...extraction(),
    fields: {
      borrowings: { value: null, state: 'MISSED', check: { passed: true, detail: 'borrowings_not_in_document' } },
    } as never,
  });

  it('passes the answers and the reader version with the COMPLETED write', async () => {
    process.env.ENABLE_FILING_AUTO_PERSIST = 'true';
    MOCK_FEATURE_FLAGS.ENABLE_FILING_AUTO_PERSIST = true;
    const d = deps({ runExtractor: vi.fn(() => ({ ok: true as const, extraction: answered() })) });

    await processPendingFilings(IPO, d);

    expect(d.setDocumentExtractionState).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'COMPLETED',
        fieldAnswers: {
          readerVersion: EXTRACTOR_VERSION,
          answers: { borrowings: { s: 'MISSED', r: 'borrowings_not_in_document' } },
        },
      })
    );
  });
});
