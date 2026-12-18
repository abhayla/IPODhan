/**
 * Regression for the admin E2E hang (2026-12-18): /admin/login never reached network idle because
 * AdminAuthProvider's /api/admin/auth/me probe returned on a 401 without reading the response, which
 * leaves the request in flight in the browser. The probe must consume or cancel the body on every path.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { AdminAuthProvider } from '@/lib/context/AdminAuthContext';

function responseWithCancelSpy(status: number, json: unknown) {
  const cancel = vi.fn(async () => undefined);
  const res = {
    ok: status >= 200 && status < 300,
    status,
    body: { cancel },
    json: vi.fn(async () => json),
  };
  return { res, cancel };
}

describe('AdminAuthProvider session probe', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('cancels the unread body when the probe answers 401', async () => {
    const { res, cancel } = responseWithCancelSpy(401, { error: 'Unauthorized' });
    const fetchMock = vi.fn(async () => res);
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AdminAuthProvider>
        <span>child</span>
      </AdminAuthProvider>
    );

    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    expect(res.json).not.toHaveBeenCalled();
  });

  it('reads the body when the probe answers 200 and does not cancel it', async () => {
    const { res, cancel } = responseWithCancelSpy(200, {
      data: { adminId: 1, adminName: 'A', isOwner: true },
    });
    vi.stubGlobal('fetch', vi.fn(async () => res));

    render(
      <AdminAuthProvider>
        <span>child</span>
      </AdminAuthProvider>
    );

    await waitFor(() => expect(res.json).toHaveBeenCalledTimes(1));
    expect(cancel).not.toHaveBeenCalled();
  });
});
