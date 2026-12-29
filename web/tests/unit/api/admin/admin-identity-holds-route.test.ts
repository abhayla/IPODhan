/** OD-256: the held-claims screen is admin only, and a limit far from its measured value is refused. */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

const execute = vi.fn();
const transaction = vi.fn(async (run: (tx: { execute: typeof execute }) => unknown) => run({ execute }));
vi.mock('@/lib/db', () => ({ getDb: () => ({ execute, transaction }), db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: vi.fn(() => ({})) }));

import { GET, POST } from '@/app/api/admin/identity-holds/route';
import { decideIdentityHold, saveIdentityLimit } from '@/lib/admin/identity-holds';

const url = 'http://localhost/api/admin/identity-holds';

describe('/api/admin/identity-holds', () => {
  it('answers 401 without admin auth and reads or writes nothing', async () => {
    expect((await GET(new NextRequest(url))).status).toBe(401);
    expect((await POST(new NextRequest(url, { method: 'POST', body: '{"action":"decide","id":"x","note":"long enough note"}' }))).status).toBe(401);
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a limit that is not editable or is far from its default', async () => {
    expect(await saveIdentityLimit('link.name_097', 6, 'reason long enough', 'a', 'A')).toMatch(/cannot be edited/);
    // Each limit has its own range: a typo can neither pass every link nor stop every link.
    expect(await saveIdentityLimit('hold.expire_days', 3000, 'reason long enough', 'a', 'A')).toMatch(/between 7 and 180/);
    expect(await saveIdentityLimit('link.min_score', 0.1, 'reason long enough', 'a', 'A')).toMatch(/between 6 and 20/);
    expect(await saveIdentityLimit('link.name_min', 7, 'reason long enough', 'a', 'A')).toMatch(/between 0.6 and 0.95/);
  });

  it('takes a company answer on an early-page hold only, and demands one there (row E-early-join-hold-release)', async () => {
    const early = { rows: [{ reason: 'NSE record may be the early page x: BAND_CONTRADICTS', candidates: [{ id: 'p1', slug: 'x' }] }] };
    // Returns what was answered and how many statements ran: one more than the checks means the claim was written.
    const answer = async (hold: unknown, decision?: Parameters<typeof decideIdentityHold>[3], page = true) => {
      execute.mockReset().mockResolvedValue({ rows: page ? [{}] : [] }).mockResolvedValueOnce(hold);
      return [await decideIdentityHold('h', 'a long enough note', 'a', decision), execute.mock.calls.length];
    };
    expect(await answer(early)).toEqual([expect.stringMatching(/same company or a different one/), 1]);
    expect(await answer(early, { outcome: 'same', ipoId: 'zz' })).toEqual([expect.stringMatching(/not one of the pages/), 1]);
    expect(await answer(early, { outcome: 'same', ipoId: 'p1' }, false)).toEqual([expect.stringMatching(/hidden, withdrawn/), 2]);
    expect(await answer(early, { outcome: 'same', ipoId: 'p1' })).toEqual([null, 3]);
    expect(await answer(early, { outcome: 'different' })).toEqual([null, 2]);
    expect(await answer({ rows: [{ reason: 'held for review', candidates: [] }] }, { outcome: 'different' })).toEqual([expect.stringMatching(/no company answer/), 1]);
    expect(await answer({ rows: [] })).toEqual(['this claim is no longer open', 1]);
  });
});
