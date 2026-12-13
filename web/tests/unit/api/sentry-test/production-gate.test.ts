import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const requireAdminAuth = vi.fn();
vi.mock('@/lib/auth/admin-auth', () => ({ requireAdminAuth: (...a: unknown[]) => requireAdminAuth(...a) }));
vi.mock('@/lib/monitoring/sentry-utils', () => ({
  captureAPIError: vi.fn(),
  trackPerformance: vi.fn(),
  addBreadcrumb: vi.fn(),
  reportMetric: vi.fn(),
  isSentryInitialized: () => false,
}));
vi.mock('@sentry/nextjs', () => ({}));

import { GET, POST } from '@/app/api/sentry-test/route';

const get = () => GET(new NextRequest('http://localhost/api/sentry-test?test=none'));
const post = () =>
  POST(new NextRequest('http://localhost/api/sentry-test', { method: 'POST', body: '{}' }));

describe('/api/sentry-test in production', () => {
  beforeEach(() => {
    requireAdminAuth.mockReset();
    vi.stubEnv('NODE_ENV', 'production');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('answers 404 with the admin switch off, without asking for auth', async () => {
    vi.stubEnv('ADMIN_PANEL_ENABLED', 'false');
    expect((await get()).status).toBe(404);
    expect((await post()).status).toBe(404);
    expect(requireAdminAuth).not.toHaveBeenCalled();
  });

  it('answers 404 to a caller who is not an admin, even with the switch on', async () => {
    vi.stubEnv('ADMIN_PANEL_ENABLED', 'true');
    requireAdminAuth.mockResolvedValue(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }));
    expect((await get()).status).toBe(404);
    expect((await post()).status).toBe(404);
  });

  it('lets an admin through with the switch on', async () => {
    vi.stubEnv('ADMIN_PANEL_ENABLED', 'true');
    requireAdminAuth.mockResolvedValue(null);
    expect((await get()).status).not.toBe(404);
  });

  it('stays open outside production', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('ADMIN_PANEL_ENABLED', 'false');
    expect((await get()).status).not.toBe(404);
    expect(requireAdminAuth).not.toHaveBeenCalled();
  });
});
