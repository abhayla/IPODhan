/**
 * E-doc-reread-order (OD-279, amends OD-32): the purge holds an IPO's files while a re-read is
 * pending, up to the 30-day hard cap, so reading upcoming IPOs first loses no closed IPO's file.
 * Real functions throughout; only the database and the file deletion are stubbed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const dbExecuteMock = vi.fn();
vi.mock('@ipodhan/shared', () => ({ db: { execute: dbExecuteMock } }));
const purgeIpoDocumentsMock = vi.fn(async (ipoId: string) => ({ ipoId, purged: true, filesDeleted: 1, bytesFreed: 10 }));
const storedFileStateMock = vi.fn(() => ({ kind: 'present' }) as const);
vi.mock('../../../src/services/document-store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/services/document-store.js')>()),
  purgeIpoDocuments: purgeIpoDocumentsMock,
  storedFileState: storedFileStateMock,
}));

const { runDocumentPurge, selectRereadCandidates, orderForRereads } = await import(
  '../../../src/services/document-cycle.js'
);
const { decidePurge, decideIpoPurge } = await import('../../../src/services/document-store.js');
const { FEATURE_FLAGS } = await import('../../../src/config/feature-flags.js');
type Row = import('../../../src/services/document-cycle.js').RereadIpoRow;
type Doc = import('../../../src/services/document-cycle.js').StoredReadDocument;

const DAY = 86_400_000;
const NOW = new Date('2026-12-23T08:30:00Z');
const ago = (n: number, from: Date = NOW) => new Date(from.getTime() - n * DAY);

describe('decidePurge: a pending re-read holds the files up to the hard cap', () => {
  const base = { closeDate: ago(20), allDocumentsRead: true, rereadPending: true, now: NOW };
  it('holds past the 7-day window', () => {
    expect(decidePurge({ ...base, lastExtractedAt: ago(8) })).toEqual({ purge: false, reason: 'reread_pending' });
  });
  it('the 30-day hard cap still purges', () => {
    expect(decidePurge({ ...base, lastExtractedAt: ago(31) })).toEqual({ purge: true, reason: 'hard_cap' });
  });
  it('a withdrawn issue is purged as before, and inside the window nothing changes', () => {
    expect(decidePurge({ ...base, withdrawn: true, lastExtractedAt: ago(8) }).purge).toBe(true);
    expect(decidePurge({ ...base, lastExtractedAt: ago(3) })).toEqual({ purge: false, reason: 'not_due' });
  });
});

describe('30 closed and 20 upcoming IPOs, one bump: no closed file is lost', () => {
  const make = (id: string, status: string, open: Date, close: Date, extracted: Date): Row => ({
    id, companyName: id, slug: id, segment: 'SME', status, openDate: open, closeDate: close,
    purgeInputs: {
      closeDate: close, withdrawn: false, unreadCount: 0, textlessCount: 0, latestExtractedAt: extracted,
      documentCount: 1, unextractedCount: 0, eligible: true,
    },
  });
  // Under the 7-day rule the 30 closed purge within 4 days and the 20 upcoming within 6.
  const rows = [
    ...Array.from({ length: 30 }, (_, i) => make(`closed-${i}`, 'CLOSED', ago(14), ago(10), ago(3 + (i % 3)))),
    ...Array.from({ length: 20 }, (_, i) => make(`upcoming-${i}`, 'UPCOMING', ago(-5 - i), ago(-7 - i), ago(1))),
  ];

  // Three document runs a day; `perRun` re-reads each (1 = new documents take the other two slots).
  it.each([1, 3])('at %i re-read(s) a run', (perRun) => {
    const pending = new Map(rows.map((r) => [r.id, r]));
    const lost: string[] = [];
    for (let run = 0; pending.size > 0 && run < 200; run++) {
      const now = new Date(NOW.getTime() + (run * DAY) / 3);
      const list = [...pending.values()];
      const docs = new Map<string, Doc[]>(list.map((r) => [r.id, [{
        ipoId: r.id, type: 'RHP', extractionStatus: 'COMPLETED', purgedUnread: false,
        sha256: r.id.padEnd(64, '0'), recordedVersion: null,
      }]]));
      const { candidates } = selectRereadCandidates(list, docs, { now, storeDir: '/s', fileState: () => ({ kind: 'present' }) });
      for (const r of orderForRereads(list, new Map(candidates.map((c) => [c.id, c]))).slice(0, perRun)) {
        pending.delete(r.id); // re-read before the purge step of this wake
      }
      for (const r of [...pending.values()]) {
        if (decideIpoPurge({ ...r.purgeInputs!, rereadPending: true }, { now }).purge) {
          pending.delete(r.id);
          lost.push(r.id);
        }
      }
    }
    expect(lost).toEqual([]);
  });
});

describe('runDocumentPurge with re-reads pending', () => {
  const flag = FEATURE_FLAGS.ENABLE_FILING_AUTO_PERSIST;
  const setFlag = (v: boolean) => ((FEATURE_FLAGS as { ENABLE_FILING_AUTO_PERSIST: boolean }).ENABLE_FILING_AUTO_PERSIST = v);
  const real = () => new Date();
  const purgeRow = (id: string, extractedDaysAgo: number) => ({
    id, close_date: ago(40, real()), status: 'LISTED', unread_count: 0, textless_count: 0,
    latest_extracted_at: ago(extractedDaysAgo, real()), document_count: 1, unextracted_count: 0, purge_eligible: true,
  });
  /** Answers the three queries by their text: the documents to re-read, their purge inputs, the purge candidates. */
  const answer = (purgeRows: ReturnType<typeof purgeRow>[], rereadDocs: Record<string, unknown>[]) => {
    dbExecuteMock.mockImplementation(async (q: unknown) => {
      const text = JSON.stringify(q);
      return { rows: text.includes('recordedVersion') ? rereadDocs : purgeRows };
    });
  };
  const doc = (ipoId: string) => ({ id: ipoId, documentId: `d-${ipoId}`, type: 'RHP', sha256: ipoId.padEnd(64, '0'), recordedVersion: null });

  beforeEach(() => {
    purgeIpoDocumentsMock.mockClear();
    setFlag(true);
  });
  afterEach(() => setFlag(flag));

  it('holds and counts the pending one; purges the one with nothing pending and the one past the hard cap', async () => {
    // A re-read that failed for good leaves the document FAILED, not COMPLETED, so the re-read query
    // never returns it: 'failed' stands for that IPO.
    answer([purgeRow('pending', 9), purgeRow('failed', 9), purgeRow('capped', 31)], [doc('pending'), doc('capped')]);
    const summary = await runDocumentPurge();
    expect(purgeIpoDocumentsMock.mock.calls.map((c) => c[0])).toEqual(['failed', 'capped']);
    expect(summary.rereadHeld).toBe(1);
  });

  it('holds nothing when extraction is switched off: no re-read can ever run', async () => {
    setFlag(false);
    answer([purgeRow('pending', 9)], [doc('pending')]);
    const summary = await runDocumentPurge();
    expect(purgeIpoDocumentsMock).toHaveBeenCalledTimes(1);
    expect(summary.rereadHeld).toBe(0);
  });
});
