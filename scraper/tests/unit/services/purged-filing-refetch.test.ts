import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  restorePurgedFinals,
  matchDownload,
  isRefetchDue,
  REFETCH_ERROR_PREFIX,
  type PurgedFinal,
} from '../../../src/services/purged-filing-refetch.js';
import { selectRereadCandidates } from '../../../src/services/document-cycle.js';
import { decideIpoPurge } from '../../../src/services/document-store.js';

const pdf = Buffer.from('%PDF-1.7 the filing that was read');
const sha256 = createHash('sha256').update(pdf).digest('hex');
const NOW = new Date('2026-12-24T10:00:00Z');
const doc = (over: Partial<PurgedFinal> = {}): PurgedFinal => ({
  ipoId: 'ipo-1', documentId: 'doc-1', type: 'RHP', sha256, url: 'https://x.example/rhp.pdf', lastError: null, ...over,
});
const deps = (body: Buffer, status = 200) => ({
  download: vi.fn(async () => ({ status, body })),
  store: vi.fn(async () => ({ stored: true as const, filePath: '/s', bytes: body.length, sha256, alreadyPresent: false })),
  recordError: vi.fn(async () => undefined),
  now: () => NOW,
});

describe('restorePurgedFinals (OD-317)', () => {
  it('stores the file again when the link serves the same bytes', async () => {
    const d = deps(pdf);
    expect(await restorePurgedFinals([doc()], d)).toEqual({ restored: 1, failed: 0, waiting: 0 });
    expect(d.store).toHaveBeenCalledWith({ ipoId: 'ipo-1', docType: 'RHP', pdf, sha256 });
    expect(d.recordError).toHaveBeenCalledWith(doc(), null);
  });

  it.each([
    [Buffer.from('%PDF another file'), 200, 'link_changed'],
    [Buffer.from(''), 404, 'link_failed (HTTP 404)'],
  ])('records why when the link no longer gives the file', async (body, status, reason) => {
    const d = deps(body as Buffer, status as number);
    expect(await restorePurgedFinals([doc()], d)).toMatchObject({ restored: 0, failed: 1 });
    expect(d.store).not.toHaveBeenCalled();
    expect(d.recordError.mock.calls[0]).toEqual([doc(), expect.stringContaining(`${REFETCH_ERROR_PREFIX}${NOW.toISOString()} ${reason}`)]);
  });

  it('asks a failed link again only after a day, and at most 3 a run', async () => {
    const recent = `${REFETCH_ERROR_PREFIX}2026-12-24T01:00:00.000Z link_failed (HTTP 404)`;
    expect(isRefetchDue(recent, NOW)).toBe(false);
    expect(isRefetchDue(`${REFETCH_ERROR_PREFIX}2026-12-23T09:00:00.000Z x`, NOW)).toBe(true);
    const d = deps(pdf);
    const five = [1, 2, 3, 4, 5].map((n) => doc({ documentId: `d${n}` }));
    expect(await restorePurgedFinals([doc({ lastError: recent }), ...five], d)).toEqual({ restored: 3, failed: 0, waiting: 3 });
    expect(d.download).toHaveBeenCalledTimes(3);
  });

  it.each(['download', 'store'] as const)('a %s that throws is recorded too, so it waits a day and others get a turn', async (step) => {
    const d = deps(pdf);
    d[step].mockRejectedValueOnce(new Error('ETIMEDOUT'));
    expect(await restorePurgedFinals([doc()], d)).toEqual({ restored: 0, failed: 1, waiting: 0 });
    expect(d.recordError).toHaveBeenCalledWith(doc(), `${REFETCH_ERROR_PREFIX}${NOW.toISOString()} ETIMEDOUT`);
  });

  it('a download that answers with an error status is never matched', () => {
    expect(matchDownload({ status: 500, body: pdf }, sha256)).toEqual({ reason: 'link_failed (HTTP 500)' });
  });
});

describe('a restored file is not purged before it is read (OD-317)', () => {
  const inputs = {
    closeDate: '2026-11-30', status: 'CLOSED', withdrawn: false, unreadCount: 0, textlessCount: 0,
    latestExtractedAt: '2026-11-01T00:00:00Z', documentCount: 1, unextractedCount: 0, rereadPending: true,
  };
  const at = { now: NOW };

  it('holds past the hard cap while a newly stored file waits for its re-read', () => {
    expect(decideIpoPurge({ ...inputs, newestFileStoredAt: new Date('2026-12-24T09:00:00Z') }, at)).toEqual({ purge: false, reason: 'reread_pending' });
  });

  it.each([
    ['the file is older than the hard cap', { newestFileStoredAt: new Date('2026-11-01T00:00:00Z') }],
    ['nothing is waiting for a re-read', { newestFileStoredAt: new Date('2026-12-24T09:00:00Z'), rereadPending: false }],
  ])('still purges when %s', (_name, over) => {
    expect(decideIpoPurge({ ...inputs, ...over }, at).purge).toBe(true);
  });
});

describe('selectRereadCandidates names the purged final filings of current IPOs', () => {
  const ipo = (id: string, over: Record<string, unknown>) => ({
    id, companyName: id, slug: id, segment: 'SME', closeDate: null, openDate: null, listingDate: null, status: 'LISTED', purgeInputs: null, ...over,
  });
  const stale = (ipoId: string, type: string) => ({
    ipoId, type, extractionStatus: 'COMPLETED', purgedUnread: false, sha256, recordedVersion: null, documentId: `${ipoId}-${type}`, url: 'https://x.example/f.pdf', extractionError: null,
  });

  it('leaves a retired document alone', () => {
    const ipos = [ipo('open', { status: 'OPEN', closeDate: '2026-12-26' })];
    const docs = new Map([['open', [{ ...stale('open', 'RHP'), isActive: false }]]]);
    const got = selectRereadCandidates(ipos, docs, { now: NOW, fileState: () => ({ kind: 'absent' }) });
    expect(got.purgedCurrent).toEqual([]);
  });

  it('takes final filings of open and just-closed IPOs, not drafts and not ones closed over 7 days (D177)', () => {
    const ipos = [
      ipo('open', { status: 'OPEN', closeDate: '2026-12-26' }),
      ipo('recent', { closeDate: '2026-12-18', listingDate: '2026-12-23' }),
      ipo('listed-closed-long-ago', { closeDate: '2026-12-02', listingDate: '2026-12-10' }),
      ipo('old', { listingDate: '2026-10-01' }),
    ];
    const docs = new Map(ipos.map((i) => [i.id, [stale(i.id, 'RHP'), stale(i.id, 'DRHP')]]));
    const got = selectRereadCandidates(ipos, docs, { now: NOW, fileState: () => ({ kind: 'absent' }) });
    expect(got.purgedCurrent?.map((d) => d.documentId)).toEqual(['open-RHP', 'recent-RHP']);
  });
});
