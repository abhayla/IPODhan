/**
 * withAdminSessionAuth: write routes that change what readers see accept a signed-in admin session only.
 * Driven through the REAL withAdminAuth; only the session lookup is mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const resolveSession = vi.hoisted(() => vi.fn());
vi.mock('@/lib/admin-accounts/admin-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/admin-accounts/admin-session')>()),
  resolveAdminSessionToken: resolveSession,
}));

import { withAdminSessionAuth } from '@/lib/middleware/admin-auth';

const handler = vi.fn(async () => new Response('ok', { status: 200 }));
const route = withAdminSessionAuth(handler);
const call = (headers: Record<string, string> = {}) =>
  route(new NextRequest('http://localhost/api/admin/x', { method: 'POST', headers: { host: 'localhost', ...headers } }));

describe('withAdminSessionAuth', () => {
  beforeEach(() => {
    vi.stubEnv('ADMIN_AUTH_TOKEN', 'machine-token-for-test');
    vi.stubEnv('ADMIN_PANEL_ENABLED', 'true');
    resolveSession.mockResolvedValue(null);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('401 without credentials', async () => {
    expect((await call()).status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it('403 for the machine token, handler never runs', async () => {
    expect((await call({ authorization: 'Bearer machine-token-for-test' })).status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it('401 for a wrong token', async () => {
    expect((await call({ authorization: 'Bearer nope' })).status).toBe(401);
  });

  it('runs the handler for a signed-in admin session (same origin)', async () => {
    resolveSession.mockResolvedValue({ adminId: 'a1', adminName: 'Admin', isOwner: false });
    const res = await call({ cookie: 'ipodhan_admin_session=x', origin: 'http://localhost' });
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect((handler.mock.calls[0] as unknown[])[1]).toMatchObject({ authMethod: 'session', adminId: 'a1' });
  });

  it('a session wins over a machine token header and still runs', async () => {
    resolveSession.mockResolvedValue({ adminId: 'a1', adminName: 'Admin', isOwner: false });
    const res = await call({ cookie: 'ipodhan_admin_session=x', origin: 'http://localhost', authorization: 'Bearer machine-token-for-test' });
    expect(res.status).toBe(200);
  });

  it('403 when the kill switch is off even with a token (401 actually: panel closed)', async () => {
    vi.stubEnv('ADMIN_PANEL_ENABLED', 'false');
    expect((await call({ authorization: 'Bearer machine-token-for-test' })).status).toBe(401);
  });
});
