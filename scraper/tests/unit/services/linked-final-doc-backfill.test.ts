import { describe, it, expect, vi } from 'vitest';
import {
  selectLinkedFinalDocs,
  fetchOutcomeFromAttempts,
  markLinkedFetch,
  nightDeadline,
  parseLinkedFetch,
  runLinkedFinalDocBackfill,
  linkSource,
  type LinkedDocRow,
  type LinkedFinalDocDeps,
} from '../../../src/services/linked-final-doc-backfill.js';

const VERSION = 'extract_filing.py@test';

const row = (over: Partial<LinkedDocRow> = {}): LinkedDocRow => ({
  ipoId: 'ipo-1',
  companyName: 'Acme Ltd',
  slug: 'acme-ltd',
  symbol: 'ACME',
  segment: 'MAINBOARD',
  cin: null,
  openDate: '2026-01-01',
  closeDate: '2026-01-05',
  listingDate: '2026-01-10',
  documentId: 'doc-1',
  type: 'PROSPECTUS',
  url: 'https://nsearchives.nseindia.com/content/ipo/P.pdf',
  exchange: 'NSE',
  sha256: null,
  extractionStatus: 'PENDING',
  extractionError: null,
  retryCount: 0,
  ...over,
});

const select = (rows: LinkedDocRow[], stored: string[] = []) =>
  selectLinkedFinalDocs(rows, { version: VERSION, todayIst: '2026-01-20', hasFile: (r) => stored.includes(r.documentId) });

describe('selectLinkedFinalDocs', () => {
  it('takes a linked final document that was never downloaded', () => {
    expect(select([row()]).map((i) => i.ipoId)).toEqual(['ipo-1']);
  });

  it('takes a downloaded-then-lost file, and leaves one still on disk to the document cycle', () => {
    expect(select([row({ sha256: 'a'.repeat(64) })])).toHaveLength(1);
    expect(select([row({ sha256: 'a'.repeat(64) })], ['doc-1'])).toHaveLength(0);
  });

  it('takes none for an IPO closed over one month ago, whose files are removed (D292)', () => {
    const traded = { listingDate: '2025-12-24', tradedDay: '2025-12-24' };
    expect(select([row({ openDate: '2025-12-15', closeDate: '2025-12-19', ...traded })])).toHaveLength(0);
    // No exchange record that it traded: the files are kept, so the final document is still wanted.
    expect(select([row({ openDate: '2025-12-15', closeDate: '2025-12-19' })])).toHaveLength(1);
    // Dates that disagree (opens after it closed) are doubt, so nothing is skipped as removed.
    expect(select([row({ openDate: '2026-01-01', closeDate: '2025-12-19' })])).toHaveLength(1);
    expect(select([row({ openDate: '2025-12-15', closeDate: '2025-12-20' })])).toHaveLength(1);
  });

  it('never takes a third-party link', () => {
    expect(select([row({ url: 'https://www.chittorgarh.com/x.pdf' })])).toHaveLength(0);
  });

  it('orders the most recently listed IPO first, and the prospectus before the RHP', () => {
    const out = select([
      row({ ipoId: 'old', documentId: 'd-old', closeDate: '2026-06-10', listingDate: '2026-06-12' }),
      row({ ipoId: 'new', documentId: 'd-rhp', type: 'RHP', closeDate: '2026-06-01', listingDate: '2026-06-20' }),
      row({ ipoId: 'new', documentId: 'd-pros', closeDate: '2026-06-01', listingDate: '2026-06-20' }),
    ]);
    expect(out.map((i) => i.ipoId)).toEqual(['new', 'old']);
    expect(out[0].docs.map((d) => d.documentId)).toEqual(['d-pros', 'd-rhp']);
  });

  it('does not ask a settled outcome again at the same reader version, and does at a new one', () => {
    const dead = markLinkedFetch(null, 'link_dead', VERSION);
    expect(select([row({ extractionError: dead })])).toHaveLength(0);
    expect(select([row({ extractionError: markLinkedFetch(null, 'link_dead', 'extract_filing.py@older') })])).toHaveLength(1);
  });

  it('asks an unreachable link three times, then stops', () => {
    let error: string | null = null;
    for (let i = 0; i < 2; i++) error = markLinkedFetch(error, 'unreachable', VERSION);
    expect(select([row({ extractionError: error })])).toHaveLength(1);
    error = markLinkedFetch(error, 'unreachable', VERSION);
    expect(select([row({ extractionError: error })])).toHaveLength(0);
  });

  it('replaces an older error with its own mark, so no half-parsed reader tag is left behind', () => {
    const old = 'blocked_after_10_attempts@extract_filing.py@2026-09-03';
    const twice = markLinkedFetch(markLinkedFetch(old, 'unreachable', VERSION), 'unreachable', VERSION);
    expect(twice).toBe(`linked_fetch:unreachable tries=2 at=${VERSION}`);
    expect(parseLinkedFetch(twice)).toEqual({ outcome: 'unreachable', tries: 2, version: VERSION });
  });
});

describe('nightDeadline', () => {
  const at = (ist: string) => Date.parse(`2026-12-24T${ist}:00+05:30`);

  it.each([
    ['22:10', '22:55'],
    ['23:10', '23:15'],
    ['23:40', '23:40'],
  ])('a run starting at %s IST starts no new IPO after %s', (start, stop) => {
    expect(nightDeadline(at(start))).toBe(at(stop));
  });

  it('gives a run outside the night window no time', () => {
    expect(nightDeadline(at('09:00'))).toBe(at('09:00'));
  });
});

describe('fetchOutcomeFromAttempts', () => {
  const at = (outcome: string, http: number) => [{ source: 'NSE', outcome, http, ms: 1 }];
  it.each([
    [at('rejected:http_error', 404), 'link_dead'],
    [at('rejected:html_body', 200), 'unreachable'],
    [at('rejected:http_error', 503), 'unreachable'],
    [at('rejected:http_error', 403), 'unreachable'],
    [at('rejected:http_error', 0), 'unreachable'],
    [at('rejected:unreadable_cover', 200), 'scan'],
    [at('rejected:unreadable_pdf', 200), 'scan'],
    [at('rejected:cover_unchecked', 200), 'unreachable'],
    [at('rejected:wrong_company', 200), 'refused'],
    [at('identity_unverified (no CIN)', 200), 'refused'],
    [at('store_full', 200), 'store_full'],
    [[], 'unreachable'],
  ])('%j -> %s', (attempts, expected) => {
    expect(fetchOutcomeFromAttempts(attempts)).toBe(expected);
  });
});

describe('linkSource', () => {
  it('treats a link off the exchange and SEBI hosts as a company-hosted copy', () => {
    expect(linkSource(row())).toBe('NSE');
    expect(linkSource(row({ url: 'https://www.sebi.gov.in/a.pdf', exchange: 'NSE' }))).toBe('SEBI');
    expect(linkSource(row({ url: 'https://www.bsesme.com/a.pdf', exchange: 'BSE' }))).toBe('BSE');
    expect(linkSource(row({ url: 'https://acme.example/a.pdf' }))).toBe('COMPANY');
  });
});

const deps = (rows: LinkedDocRow[], over: Partial<LinkedFinalDocDeps> = {}): LinkedFinalDocDeps => ({
  loadRows: async () => rows,
  version: VERSION,
  hasFile: () => false,
  acquireLock: async () => async () => {},
  fetch: vi.fn(async () => ({ stored: true, attempts: [] })),
  read: vi.fn(async () => ({ status: 'COMPLETED' })),
  mark: vi.fn(async () => {}),
  now: () => 0,
  deadlineMs: 1000,
  cap: 10,
  todayIst: '2026-01-20',
  ...over,
});

describe('runLinkedFinalDocBackfill', () => {
  const rows = Array.from({ length: 12 }, (_, i) =>
    row({ ipoId: `ipo-${i}`, documentId: `doc-${i}`, closeDate: `2026-01-${String(i + 1).padStart(2, '0')}` })
  );

  it('fetches and reads at most the nightly cap, latest closed first', async () => {
    const d = deps(rows);
    const summary = await runLinkedFinalDocBackfill(d);
    expect(summary).toMatchObject({ queued: 12, attempted: 10, outcomes: { read: 10 } });
    expect(vi.mocked(d.fetch).mock.calls[0][0].ipoId).toBe('ipo-11');
  });

  it('records why a link failed, then tries the next final document of that IPO', async () => {
    const d = deps([row(), row({ documentId: 'doc-2', type: 'RHP' })], {
      fetch: vi.fn(async (_ipo, doc) =>
        doc.documentId === 'doc-1'
          ? { stored: false, attempts: [{ source: 'NSE', outcome: 'rejected:http_error', http: 404, ms: 1 }] }
          : { stored: true, attempts: [] }
      ),
    });
    const summary = await runLinkedFinalDocBackfill(d);
    expect(d.mark).toHaveBeenCalledWith(expect.objectContaining({ documentId: 'doc-1' }), 'link_dead');
    expect(summary.outcomes).toEqual({ link_dead: 1, read: 1 });
  });

  it('marks nothing and stops when the store is full', async () => {
    const d = deps(rows, {
      fetch: vi.fn(async () => ({ stored: false, attempts: [{ source: 'NSE', outcome: 'store_full', http: 200, ms: 1 }] })),
    });
    const summary = await runLinkedFinalDocBackfill(d);
    expect(d.fetch).toHaveBeenCalledTimes(1);
    expect(d.mark).not.toHaveBeenCalled();
    expect(summary.stopped).toBe('store_full');
  });

  it('starts no new IPO past the deadline', async () => {
    let t = 0;
    const d = deps(rows, { now: () => (t += 600), deadlineMs: 1000 });
    const summary = await runLinkedFinalDocBackfill(d);
    expect(summary.attempted).toBe(1);
    expect(summary.stopped).toBe('deadline');
  });

  it('starts no second document of an IPO past the deadline', async () => {
    let t = 0;
    const d = deps([row(), row({ documentId: 'doc-2', type: 'RHP' })], {
      now: () => (t += 600),
      deadlineMs: 1000,
      fetch: vi.fn(async () => ({ stored: false, attempts: [{ source: 'NSE', outcome: 'rejected:http_error', http: 404, ms: 1 }] })),
    });
    const summary = await runLinkedFinalDocBackfill(d);
    expect(d.fetch).toHaveBeenCalledTimes(1);
    expect(summary.stopped).toBe('deadline');
  });

  it('stops when another process holds the extraction lock', async () => {
    const d = deps(rows, { acquireLock: async () => null });
    const summary = await runLinkedFinalDocBackfill(d);
    expect(d.fetch).not.toHaveBeenCalled();
    expect(summary.stopped).toBe('locked');
  });

  it('counts a download that throws as a try, so it cannot take a slot every night', async () => {
    const d = deps([row()], { fetch: vi.fn().mockRejectedValue(new Error('socket hang up')) });
    const summary = await runLinkedFinalDocBackfill(d);
    expect(d.mark).toHaveBeenCalledWith(expect.objectContaining({ documentId: 'doc-1' }), 'unreachable');
    expect(summary.outcomes).toEqual({ error: 1 });
  });

  it('keeps going when one IPO throws', async () => {
    const d = deps(rows.slice(0, 2), {
      read: vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ status: 'MANUAL_REVIEW' }),
    });
    const summary = await runLinkedFinalDocBackfill(d);
    expect(summary.outcomes).toEqual({ error: 1, read_refused: 1 });
  });
});
