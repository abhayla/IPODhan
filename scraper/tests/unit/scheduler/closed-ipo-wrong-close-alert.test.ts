// implements: requirement 1.16, detection (E-closed-job-wrong-close-unseen): when the closed-IPO job's
// wrong-close report is above 0, one admin alert with the count goes through the admin-alerts path.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { send, report, claimed } = vi.hoisted(() => ({
  send: vi.fn(),
  report: vi.fn(),
  claimed: new Set<string>(),
}));
vi.mock('../../../src/scheduler/closed-ipo-wrong-close.js', () => ({ reportWrongCloses: report }));
vi.mock('../../../src/services/owner-notify.js', () => ({ sendOwnerAlert: send }));
vi.mock('../../../src/services/live-slot-miss-monitor.js', () => ({
  redisClaims: () => ({ isClaimed: async (k: string) => claimed.has(k), claim: async (k: string) => void claimed.add(k) }),
}));
vi.mock('@ipodhan/shared', async (actual) => ({ ...(await actual<object>()), getRedisClient: () => ({}) }));

import { runClosedIpoJob } from '../../../src/scheduler/closed-ipo-job.js';

const wrong = (n: number) => ({
  checked: 20,
  wrong: n,
  rows: Array.from({ length: n }, (_, i) => ({ slug: `ipo-${i}`, field: 'ipos.lot_size', reason: 'VALUE_EMPTY' })),
  unreadable: 0,
});
const run = (at: string) =>
  runClosedIpoJob({
    db: { execute: vi.fn(async () => ({ rows: [] })), insert: vi.fn() } as never,
    isCycleLockHeld: async () => false,
    resourceIpo: vi.fn(),
    resourcedAtVersion: 'v1',
    snapshotFieldSources: async () => ({ path: 'snap.json', rows: 0 }),
    now: new Date(at),
  });

describe('closed-IPO job: the wrong-close report reaches the owner', () => {
  beforeEach(() => {
    claimed.clear();
    send.mockReset().mockResolvedValue({ sent: true });
    report.mockReset();
  });

  it('sends one alert with the count, once a night, however often the job wakes', async () => {
    report.mockResolvedValue(wrong(12));
    await run('2026-12-29T16:40:00Z'); // 22:10 IST
    await run('2026-12-29T19:10:00Z'); // 00:40 IST, the same night
    expect(send).toHaveBeenCalledTimes(1);
    const [severity, title, opts] = send.mock.calls[0];
    expect(severity).toBe('P2');
    expect(title).toContain('12');
    expect(opts.body).toContain('ipo-0 ipos.lot_size VALUE_EMPTY');
    expect(opts.body).toContain('2 more');
    expect(opts.dedupeKey).toMatch(/^admin-wrong-close:.*:2026-12-29$/);
  });

  it('sends nothing when the report is 0', async () => {
    report.mockResolvedValue(wrong(0));
    await run('2026-12-29T16:40:00Z');
    expect(send).not.toHaveBeenCalled();
  });

  it('an alert the gateway did not accept is not claimed: the next wake sends it', async () => {
    report.mockResolvedValue(wrong(1));
    send.mockResolvedValueOnce({ sent: false, reason: 'timeout' });
    await run('2026-12-29T16:40:00Z');
    await run('2026-12-29T17:10:00Z');
    expect(send).toHaveBeenCalledTimes(2);
  });
});
