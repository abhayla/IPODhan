/** OD-256: the held-claims screen is admin only, and a limit far from its measured value is refused. */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

const execute = vi.fn();
vi.mock('@/lib/db', () => ({ getDb: () => ({ execute, transaction: vi.fn() }), db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: vi.fn(() => ({})) }));

import { GET, POST } from '@/app/api/admin/identity-holds/route';
import { saveIdentityLimit } from '@/lib/admin/identity-holds';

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
});
