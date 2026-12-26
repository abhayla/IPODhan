/**
 * OD-370: NSE publishes a mainboard final prospectus as `corporate/FP_<ISIN>_<DDMONYYYY>.pdf`.
 * The ISINs, dates and file names below are the ones NSE answered 200 for on 26 Dec 2026.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  nseFinalProspectusUrls,
  runNseFinalProspectusPass,
  NSE_FINAL_IPOS_PER_WAKE,
  type NseFinalIpo,
} from '../../../src/services/nse-final-prospectus.js';

const NOW = new Date('2026-12-26T06:00:00Z');
const REAL: Array<[string, string, string]> = [
  ['INE1EEP01028', '2026-12-14', 'FP_INE1EEP01028_15DEC2026.pdf'],
  ['INE077301021', '2026-12-08', 'FP_INE077301021_09DEC2026.pdf'],
  ['INE1HT701013', '2026-12-21', 'FP_INE1HT701013_23DEC2026.pdf'],
  ['INE1WHW01011', '2026-12-04', 'FP_INE1WHW01011_07DEC2026.pdf'],
  ['INE0PJD01021', '2026-11-30', 'FP_INE0PJD01021_02DEC2026.pdf'],
];

const ipo = (over: Partial<NseFinalIpo> = {}): NseFinalIpo => ({
  id: 'ipo-1',
  companyName: 'Lalbaba Engineering Limited',
  symbol: 'LALBABA',
  segment: 'MAINBOARD',
  status: 'LISTED',
  isin: 'INE1EEP01028',
  cin: 'U30204WB2006PLC110060',
  openDate: '2026-12-10',
  closeDate: '2026-12-14',
  listingDate: '2026-12-17',
  ...over,
});

function redisFake() {
  const held = new Map<string, string>();
  const ttl = new Map<string, number>();
  return {
    held,
    ttl,
    get: async (k: string) => held.get(k) ?? null,
    set: async (k: string, v: string, _mode: string, seconds: number) => {
      held.set(k, v);
      ttl.set(k, seconds);
    },
  };
}

function storeFake(state = 'NOT_YET_FILED') {
  return {
    ensureRow: vi.fn(async (ipoId: string, docType: string) => ({ id: `row-${ipoId}-${docType}`, state })),
    update: vi.fn(async () => undefined),
  };
}

/** A runner that stores only the URL NSE really serves. */
function runnerFake(serves: string) {
  return {
    fetchLinkedDocument: vi.fn(async (_ipo: unknown, link: { url: string }) =>
      link.url.endsWith(serves)
        ? {
            attempts: [{ source: 'NSE', http: 200, ms: 1, outcome: 'stored_as:PROSPECTUS', url: link.url }],
            stored: { documentId: 'doc-1', storedType: 'PROSPECTUS' },
          }
        : { attempts: [{ source: 'NSE', http: 404, ms: 1, outcome: 'rejected:http_status', url: link.url }], stored: null }
    ),
  };
}

const logger = { info: vi.fn(), warn: vi.fn() };
const deps = (over: Record<string, unknown>) => ({
  redis: redisFake(),
  logger,
  now: NOW,
  hasTime: () => true,
  store: storeFake(),
  ...over,
});

describe('nseFinalProspectusUrls', () => {
  it.each(REAL)('includes the file NSE really serves for %s', (isin, closeDate, file) => {
    expect(nseFinalProspectusUrls(isin, closeDate, NOW).map((c) => c.url)).toContain(
      `https://nsearchives.nseindia.com/corporate/${file}`
    );
  });

  it('asks only for days after the close, at most a week of them, never a future day', () => {
    expect(nseFinalProspectusUrls('INE1EEP01028', '2026-12-14', NOW).map((c) => c.date)).toEqual([
      '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21',
    ]);
    // 20:00 UTC on the 22nd is already the 23rd in India.
    expect(
      nseFinalProspectusUrls('INE1HT701013', '2026-12-21', new Date('2026-12-22T20:00:00Z')).map((c) => c.date)
    ).toEqual(['2026-12-22', '2026-12-23']);
  });

  it('asks nothing for an issue still open or without a usable ISIN', () => {
    expect(nseFinalProspectusUrls('INE1EEP01028', '2026-12-26', NOW)).toEqual([]);
    expect(nseFinalProspectusUrls('', '2026-12-14', NOW)).toEqual([]);
    expect(nseFinalProspectusUrls('INE1EEP01028/../x', '2026-12-14', NOW)).toEqual([]);
  });
});

describe('runNseFinalProspectusPass', () => {
  it('downloads through the runner until NSE answers, then stops', async () => {
    const runner = runnerFake('FP_INE1EEP01028_15DEC2026.pdf');
    const summary = await runNseFinalProspectusPass(deps({ loadMissing: async () => [ipo()], runner }) as never);
    expect(summary).toEqual({ missing: 1, asked: 1, stored: 1 });
    expect(runner.fetchLinkedDocument).toHaveBeenCalledTimes(1);
    expect(runner.fetchLinkedDocument.mock.calls[0]).toEqual([
      expect.objectContaining({ id: 'ipo-1', companyName: 'Lalbaba Engineering Limited', stage: 'LISTED' }),
      expect.objectContaining({ type: 'PROSPECTUS', source: 'NSE', filingDate: new Date('2026-12-15T00:00:00Z') }),
    ]);
  });

  it('marks the PROSPECTUS fetch row found, with the stored document', async () => {
    const store = storeFake();
    const runner = runnerFake('FP_INE1EEP01028_15DEC2026.pdf');
    await runNseFinalProspectusPass(deps({ loadMissing: async () => [ipo()], runner, store }) as never);
    expect(store.ensureRow).toHaveBeenCalledWith('ipo-1', 'PROSPECTUS');
    expect(store.update).toHaveBeenCalledWith(
      'row-ipo-1-PROSPECTUS',
      expect.objectContaining({ state: 'FOUND', documentId: 'doc-1' })
    );
  });

  it('stops the pass when NSE does not answer, and asks that IPO again within the slot', async () => {
    for (const http of [0, 403, 429, 503]) {
      const runner = {
        fetchLinkedDocument: vi.fn(async (_i: unknown, link: { url: string }) => ({
          attempts: [{ source: 'NSE', http, ms: 1, outcome: 'rejected:http_status', url: link.url }],
          stored: null,
        })),
      };
      const redis = redisFake();
      const summary = await runNseFinalProspectusPass(
        deps({ loadMissing: async () => [ipo(), ipo({ id: 'ipo-2' })], runner, redis }) as never
      );
      expect(runner.fetchLinkedDocument).toHaveBeenCalledTimes(1);
      expect(summary).toEqual({ missing: 2, asked: 1, stored: 0 });
      expect(redis.ttl.get([...redis.held.keys()][0])).toBeLessThanOrEqual(60 * 60);
    }
  });

  it('checks the time before every request, not only between IPOs', async () => {
    let left = 3;
    const runner = runnerFake('nothing.pdf');
    const redis = redisFake();
    await runNseFinalProspectusPass(
      deps({ loadMissing: async () => [ipo()], runner, redis, hasTime: () => left-- > 0 }) as never
    );
    expect(runner.fetchLinkedDocument.mock.calls.length).toBeLessThan(7);
    expect(redis.held.size).toBe(0); // unfinished, so the next wake asks again
  });

  it('asks each IPO once per data slot', async () => {
    const runner = runnerFake('nothing.pdf');
    const shared = deps({ loadMissing: async () => [ipo()], runner });
    await runNseFinalProspectusPass(shared as never);
    const calls = runner.fetchLinkedDocument.mock.calls.length;
    const again = await runNseFinalProspectusPass(shared as never);
    expect(calls).toBe(7);
    expect(runner.fetchLinkedDocument).toHaveBeenCalledTimes(calls);
    expect(again).toEqual({ missing: 1, asked: 0, stored: 0 });
  });

  it('takes a bounded number per wake and stops when the wake has no time', async () => {
    const many = Array.from({ length: NSE_FINAL_IPOS_PER_WAKE + 3 }, (_, i) => ipo({ id: `ipo-${i}` }));
    const runner = runnerFake('FP_INE1EEP01028_15DEC2026.pdf');
    const summary = await runNseFinalProspectusPass(deps({ loadMissing: async () => many, runner }) as never);
    expect(summary.asked).toBe(NSE_FINAL_IPOS_PER_WAKE);
    const none = await runNseFinalProspectusPass(
      deps({ loadMissing: async () => many, runner, hasTime: () => false }) as never
    );
    expect(none.asked).toBe(0);
  });

  it('one IPO that throws does not stop the others', async () => {
    const good = runnerFake('FP_INE1EEP01028_15DEC2026.pdf');
    const runner = {
      fetchLinkedDocument: vi.fn(async (i: { id: string }, link: { url: string }) => {
        if (i.id === 'bad') throw new Error('boom');
        return good.fetchLinkedDocument(i, link);
      }),
    };
    const summary = await runNseFinalProspectusPass(
      deps({ loadMissing: async () => [ipo({ id: 'bad' }), ipo()], runner }) as never
    );
    expect(summary).toEqual({ missing: 2, asked: 2, stored: 1 });
  });
});
