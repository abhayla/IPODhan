/**
 * A32: the public admin-session probe answers 200 to a visitor (never 401), 200 with the identity to a
 * signed-in admin, never caches, and public pages no longer call the 401-ing admin route.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const getSession = vi.fn();
vi.mock('@/lib/admin-accounts/admin-session', () => ({
  getAdminSessionFromCookies: () => getSession(),
}));

import { GET } from '@/app/api/session/admin/route';

const expectPrivate = (res: Response) => {
  expect(res.headers.get('cache-control')).toBe('private, no-store, max-age=0');
  expect(res.headers.get('cdn-cache-control')).toBe('no-store');
  expect(res.headers.get('cloudflare-cdn-cache-control')).toBe('no-store');
  expect(res.headers.get('vary')?.toLowerCase()).toContain('cookie');
};

describe('GET /api/session/admin', () => {
  beforeEach(() => getSession.mockReset());

  it('visitor with no session: 200, success false, no identity, no-store', async () => {
    getSession.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: false, data: null });
    expectPrivate(res);
  });

  it('signed-in admin: 200, success true, identity', async () => {
    getSession.mockResolvedValue({ adminId: 'a1', adminName: 'Abhay', isOwner: true });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { adminId: 'a1', adminName: 'Abhay', isOwner: true } });
    expectPrivate(res);
  });
});

describe('public pages do not call the admin gate', () => {
  it('useAdminSession fetches /api/session/admin, not /api/admin/*', () => {
    const src = readFileSync(join(process.cwd(), 'hooks/useAdminSession.ts'), 'utf8');
    expect(src).toMatch(/fetch\(\s*'\/api\/session\/admin'/);
    expect(src).not.toMatch(/fetch\(\s*'\/api\/admin\//);
  });
});
