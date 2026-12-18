/**
 * POST and DELETE /api/admin/overrides (designlog D31): only a signed-in admin session changes what readers see;
 * the machine token (Bearer ADMIN_AUTH_TOKEN) gets 403. Driven through the REAL withAdminAuth; the override code
 * is mocked so a refusal is proven by it NOT being called.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { save, preview, remove } = vi.hoisted(() => ({
  save: vi.fn(async () => ({ issues: [] })),
  preview: vi.fn(async () => ({ issues: [] })),
  remove: vi.fn(async () => ({ issues: [], removed: 1 })),
}));
vi.mock('@/lib/admin/field-overrides', () => ({
  editableFieldKeys: vi.fn(() => []),
  buildPreview: preview,
  saveOverrides: save,
  removeOverride: remove,
  ipoFieldView: vi.fn(),
  listOverrides: vi.fn(async () => []),
  searchIpos: vi.fn(async () => []),
}));
vi.mock('@/lib/db', () => ({ db: {}, getDb: () => ({}) }));

import { DELETE, GET, POST } from '@/app/api/admin/overrides/route';

const ID = '11111111-1111-4111-8111-111111111111';
const machine = { authorization: 'Bearer machine-token-for-test' };
const body = JSON.stringify({ action: 'save', fieldKey: 'ipos.price_band_max', decision: 'ADMIN_WINS', value: 100, reason: 'a reason that is long enough', ipoIds: [ID] });
const post = (headers: Record<string, string> = {}) => POST(new NextRequest('http://localhost/api/admin/overrides', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }));
const del = (headers: Record<string, string> = {}) => DELETE(new NextRequest(`http://localhost/api/admin/overrides?ipoId=${ID}&field=ipos.price_band_max`, { method: 'DELETE', headers }));

describe('/api/admin/overrides write methods', () => {
  beforeEach(() => {
    vi.stubEnv('ADMIN_AUTH_TOKEN', 'machine-token-for-test');
    vi.stubEnv('ADMIN_PANEL_ENABLED', 'true');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('POST answers 401 without credentials', async () => {
    expect((await post()).status).toBe(401);
    expect(save).not.toHaveBeenCalled();
  });

  it('POST refuses the machine token with 403 and never previews or saves', async () => {
    expect((await post(machine)).status).toBe(403);
    expect(save).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
  });

  it('DELETE refuses the machine token with 403 and never removes', async () => {
    expect((await del(machine)).status).toBe(403);
    expect(remove).not.toHaveBeenCalled();
  });

  it('GET still accepts the machine token (read only)', async () => {
    const res = await GET(new NextRequest('http://localhost/api/admin/overrides?view=catalog', { headers: machine }));
    expect(res.status).toBe(200);
  });
});
