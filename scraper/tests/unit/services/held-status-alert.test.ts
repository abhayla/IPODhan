import { describe, it, expect, vi } from 'vitest';
import { alertHeldStatusContradictions } from '../../../src/services/held-status-alert.js';

const held = { id: 'ipo-1', slug: 's-1', companyName: 'Co One Ltd', held: 'OPEN', byDates: 'CLOSED' };

function deps(sent = true) {
  const claimed = new Set<string>();
  return {
    env: 'staging',
    now: new Date('2026-12-26T05:00:00+05:30'),
    isClaimed: async (k: string) => claimed.has(k),
    claim: async (k: string) => { claimed.add(k); },
    send: vi.fn(async () => (sent ? { sent: true } : { sent: false, reason: 'HTTP 500' })),
  };
}

describe('held status alert', () => {
  it('alerts once per IPO per day', async () => {
    const d = deps();
    expect(await alertHeldStatusContradictions({ heldContradictions: [held] }, d)).toBe(1);
    expect(await alertHeldStatusContradictions({ heldContradictions: [held] }, d)).toBe(0);
    expect(d.send).toHaveBeenCalledTimes(1);
    expect((d.send.mock.calls[0] as unknown[]).slice(0, 2)).toEqual(['P1', expect.stringContaining('Co One Ltd')]);
  });

  it('tries again when the alert did not leave, and says nothing with nothing held', async () => {
    const d = deps(false);
    await alertHeldStatusContradictions({ heldContradictions: [held] }, d);
    await alertHeldStatusContradictions({ heldContradictions: [held] }, d);
    expect(d.send).toHaveBeenCalledTimes(2);
    expect(await alertHeldStatusContradictions({}, d)).toBe(0);
  });
});
