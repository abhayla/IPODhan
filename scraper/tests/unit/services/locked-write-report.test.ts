import { describe, it, expect } from 'vitest';
import { fitOverwritePart } from '../../../src/services/locked-write-report.js';
import { runAdminDigest, type AdminDigestDeps, type RecordedAdminEvent } from '../../../src/services/admin-alerts.js';

const link = (slug: string) => `https://x/ipos/${slug}`;
const event = (n: number, over: Partial<RecordedAdminEvent> = {}): RecordedAdminEvent => ({
  at: '2026-12-30 08:35:00', type: 'admin-value-overwritten', ipoId: `i${n}`, slug: `ipo-${n}`, status: 'OPEN',
  field: 'ipos.closeDate', detail: 'changed', companyName: `Company ${n} Limited`, record: 'ipodhan-scraper',
  change: { from: '2026-12-30', to: '2027-01-02' }, auditId: `lock-${n}`, ...over,
});

describe('writes over admin values in the digest (requirement 8.2)', () => {
  it('one line per IPO, field and writer, with the count, the first value, the last value and the IST time', () => {
    const { lines } = fitOverwritePart(
      [event(1), event(1, { at: '2026-12-30 09:05:00', change: { from: '2027-01-02', to: '2027-01-05' } })],
      link
    );
    expect(lines).toEqual([
      'Written over an admin value (2):',
      '- Company 1 Limited (OPEN): ipos.closeDate changed by ipodhan-scraper, 2 times, last 30 Dec, 14:35 IST, 2026-12-30 -> 2027-01-05 - https://x/ipos/ipo-1',
    ]);
  });

  it('what does not fit is carried to the next message, never dropped', async () => {
    const events = Array.from({ length: 30 }, (_, n) => event(n));
    const saved: RecordedAdminEvent[][] = [];
    const sentIds: string[][] = [];
    let body = '';
    const deps: AdminDigestDeps = {
      now: new Date('2026-12-31T04:00:00Z'),
      env: 'test',
      isClaimed: async () => false,
      claim: async () => {},
      send: async (_s, _t, o) => {
        body = o.body!;
        return { sent: true } as never;
      },
      loadQueueCounts: async () => [],
      loadEvents: async () => [],
      loadAuditEvents: async () => events,
      saveCarried: async (e) => void saved.push(e),
      markSentAuditIds: async (ids) => void sentIds.push(ids),
    };
    await runAdminDigest(deps);
    const listed = body.split('\n').filter((l) => l.includes('ipos.closeDate changed by')).length;
    expect(body.length).toBeLessThanOrEqual(3800);
    expect(listed).toBeGreaterThan(0);
    expect(listed).toBeLessThan(30);
    expect(saved[0]).toHaveLength(30 - listed);
    expect(sentIds[0]).toHaveLength(listed);

    // The next morning the carried ones are listed in the same part.
    await runAdminDigest({ ...deps, loadAuditEvents: async () => [], loadCarried: async () => saved[0] });
    expect(body).toContain(`Written over an admin value (${30 - listed}):`);
    expect(body).not.toContain('Left out of an earlier message');
  });

  it('different rows of one table are different records: no line joins their values', () => {
    const rows = ['acme', 'bharat', 'coral'].map((peer, n) =>
      event(1, { field: 'peer_companies.peRatio', rowKey: peer, auditId: `lock-p${n}`, change: { from: `old${n}`, to: `new${n}` } })
    );
    const { lines } = fitOverwritePart(rows, link);
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain('peer_companies.peRatio [acme] changed by ipodhan-scraper');
    expect(lines[1]).toContain('old0 -> new0');
    expect(lines.join('\n')).not.toContain('old0 -> new2');
  });

  it('a carried record is never merged with another or dropped at the carried limit', async () => {
    const events = Array.from({ length: 150 }, (_, n) => event(n % 2, { auditId: `lock-${n}` }));
    let carried: RecordedAdminEvent[] = [];
    let body = '';
    const deps: AdminDigestDeps = {
      now: new Date('2026-12-31T04:00:00Z'),
      env: 'test',
      isClaimed: async () => false,
      claim: async () => {},
      send: async (_s, _t, o) => {
        body = o.body!;
        return { sent: true } as never;
      },
      loadQueueCounts: async () => [],
      loadEvents: async () => [],
      loadAuditEvents: async () => events,
      // Room for one group only, so the second IPO's records are carried.
      loadJobFailureLines: async () => [],
      saveCarried: async (e) => void (carried = e),
    };
    const many = Array.from({ length: 12 }, (_, n) => event(n + 10, { auditId: `lock-m${n}` }));
    await runAdminDigest({ ...deps, loadAuditEvents: async () => [...many, ...events] });
    const listedNow = Number(/Written over an admin value \((\d+)\)/.exec(body)![1]);
    const listedLines = body.split('\n').filter((l) => l.includes('ipos.closeDate changed by'));
    expect(listedNow).toBe(162);
    const counted = listedLines.reduce((n, l) => n + Number(/(\d+) times/.exec(l)?.[1] ?? 1), 0);
    expect(counted + carried.length).toBe(162);
  });
});
