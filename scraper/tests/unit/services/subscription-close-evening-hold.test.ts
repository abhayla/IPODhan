/**
 * Requirements 1.28 and 1.32 (row E-live-scan-until-1930): after the 17:00 cut-off of the closing day
 * the half-hourly scan stores no total below the stored one. The final pass alone rules on a lower total.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createSubscriptionSnapshot } from '../../../src/services/data-persister.js';
import { logger } from '../../../src/utils/logger.js';
import type { ScrapedSubscription } from '../../../src/utils/validators.js';

const CLOSE = '2027-01-04';
const at = (ist: string, day = CLOSE) => new Date(`${day}T${ist}:00+05:30`);

type Row = { id: string; totalSubscription: string; scope: string | null; timestamp: Date };

function repo(rows: Row[], segment = 'MAINBOARD', closeDate = CLOSE) {
  const newest = (list: Row[]) => [...list].sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())[0] ?? null;
  const written: any[] = [];
  return {
    written,
    db: undefined,
    findIssueContext: vi.fn(async () => ({ segment, listingExchanges: ['BSE'], closeDate })),
    findLatest: vi.fn(async (_id: string, o?: { scope?: string }) => {
      const scope = o?.scope ?? 'CONSOLIDATED';
      return newest(rows.filter((r) => scope === 'ALL' || (scope === 'CONSOLIDATED' ? r.scope === 'CONSOLIDATED' || r.scope === null : r.scope === scope)));
    }),
    findShown: vi.fn(async () => newest(rows)),
    hasExchangeReading: vi.fn(async () => true),
    createSnapshot: vi.fn(async (d: any) => {
      written.push(d);
      return { id: 'new', ...d };
    }),
  };
}

const stored = (total: number, scope: string | null): Row => ({
  id: 'old',
  totalSubscription: total.toFixed(2),
  scope,
  timestamp: at('18:20'),
});

const reading = (total: number, extra: Partial<ScrapedSubscription> = {}): ScrapedSubscription =>
  ({ ipoCompanyName: 'X', totalSubscription: total, qibSubscription: 1, timestamp: new Date().toISOString(), ...extra }) as ScrapedSubscription;

const CASES = [
  { name: 'mainboard, NSE consolidated with share counts', segment: 'MAINBOARD', scope: 'CONSOLIDATED', source: 'NSE', extra: { coverage: 'CONSOLIDATED' as const, totalSharesBid: 900, sharesOffered: 10 } },
  { name: 'mainboard, consolidated without share counts', segment: 'MAINBOARD', scope: 'CONSOLIDATED', source: 'NSE', extra: { coverage: 'CONSOLIDATED' as const } },
  { name: 'NSE SME, consolidated with share counts', segment: 'SME', scope: 'CONSOLIDATED', source: 'NSE', extra: { coverage: 'CONSOLIDATED' as const, totalSharesBid: 900, sharesOffered: 10 } },
  { name: 'NSE SME, own book stored, consolidated answer', segment: 'SME', scope: 'NSE_ONLY', source: 'NSE', extra: { coverage: 'CONSOLIDATED' as const, totalSharesBid: 900, sharesOffered: 10 } },
  { name: 'BSE SME', segment: 'SME', scope: 'BSE_ONLY', source: 'BSE', extra: {} },
  { name: 'BSE SME with share counts', segment: 'SME', scope: 'BSE_ONLY', source: 'BSE', extra: { totalSharesBid: 900, sharesOffered: 10 } },
];

describe('closing evening: the half-hourly scan stores no lower total', () => {
  beforeEach(() => vi.useFakeTimers({ now: at('19:05') }));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const save = (r: ReturnType<typeof repo>, c: (typeof CASES)[number], total: number, options: Record<string, unknown> = {}) =>
    createSubscriptionSnapshot(r as never, 'ipo-1', reading(total, c.extra), { source: c.source, ...options });

  for (const c of CASES) {
    describe(c.name, () => {
      it('holds a lower total, its categories with it, and logs both figures once', async () => {
        const warn = vi.spyOn(logger, 'warn');
        const r = repo([stored(105, c.scope)], c.segment);
        expect(await save(r, c, 90)).toBeNull();
        expect(r.written).toHaveLength(0);
        const held = warn.mock.calls.filter(([o]: any) => o?.persistedTotal === 105 && o?.candidateTotal === 90);
        expect(held).toHaveLength(1);
      });

      it('stores an equal or higher total', async () => {
        for (const total of [105, 106]) {
          const r = repo([stored(105, c.scope)], c.segment);
          expect(await save(r, c, total)).toBe('new');
        }
      });

      it('stores a reading when nothing is stored', async () => {
        expect(await save(repo([], c.segment), c, 90)).toBe('new');
      });
    });
  }

  const nse = CASES[0];

  it('holds from the 17:00 cut-off', async () => {
    vi.setSystemTime(at('17:00'));
    expect(await save(repo([stored(105, 'CONSOLIDATED')]), nse, 90)).toBeNull();
  });

  it('changes nothing before the cut-off or for an IPO closing tomorrow', async () => {
    vi.setSystemTime(at('16:59'));
    expect(await save(repo([stored(105, 'CONSOLIDATED')]), nse, 90)).toBe('new');
    vi.setSystemTime(at('19:05'));
    expect(await save(repo([stored(105, 'CONSOLIDATED')], 'MAINBOARD', '2027-01-05'), nse, 90)).toBe('new');
  });

  it('leaves the final pass, the next-day rule and the early-reading repair as they were', async () => {
    for (const options of [{ mustBeShown: true }, { lowerRepeatedAfterClose: true }, { replacesEarlyReading: true }]) {
      expect(await save(repo([stored(105, 'CONSOLIDATED')]), nse, 90, options)).toBe('new');
    }
  });

  it('compares a BSE-only reading with the last BSE-only row, not a consolidated one', async () => {
    // The consolidated row is lower than the reading, so only the BSE-only row can hold it.
    const rows = [{ ...stored(80, 'CONSOLIDATED'), id: 'c', timestamp: at('10:00') }, stored(105, 'BSE_ONLY')];
    expect(await save(repo(rows, 'SME'), CASES[4], 90)).toBeNull();
  });

  it('lets an exchange figure replace a Chittorgarh stand-in', async () => {
    const r = repo([stored(105, null)]);
    expect(await save(r, nse, 90)).toBe('new');
  });
});
