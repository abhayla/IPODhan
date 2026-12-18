/**
 * DELETE /api/admin/overrides takes its reason in a JSON body (the URL is logged) and refuses a short or missing
 * reason with 400 before anything is removed. The session admin is injected; removeOverride is the REAL function,
 * so the database is never reached on a refusal (getDb throws).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn(() => { throw new Error('database must not be touched'); }) }));
vi.mock('@/lib/db', () => ({ db: {}, getDb }));
vi.mock('@/lib/middleware/admin-auth', () => ({
  withAdminAuth: (h: (r: NextRequest, a: { authMethod: string; adminName: string }) => unknown) => (r: NextRequest) => h(r, { authMethod: 'session', adminName: 'tester' }),
}));

import { DELETE } from '@/app/api/admin/overrides/route';

const ID = '11111111-1111-4111-8111-111111111111';
const send = (body: unknown, query = '') =>
  DELETE(new NextRequest(`http://localhost/api/admin/overrides${query}`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }));

describe('DELETE /api/admin/overrides reason', () => {
  beforeEach(() => { getDb.mockClear(); });
  it.each([undefined, '', 'too short', '          x         '])('answers 400 for reason %j', async (reason) => {
    const res = await send({ ipoId: ID, field: 'ipos.price_band_max', reason });
    expect(res.status).toBe(400);
    expect((await res.json()).success).toBe(false);
    expect(getDb).not.toHaveBeenCalled();
  });

  it('ignores a reason sent in the URL (answers 400)', async () => {
    const res = await send({ ipoId: ID, field: 'ipos.price_band_max' }, '?reason=a%20reason%20that%20is%20long%20enough');
    expect(res.status).toBe(400);
  });

  it('a long reason in the body passes validation and reaches the database layer', async () => {
    await send({ ipoId: ID, field: 'ipos.price_band_max', reason: 'a reason that is long enough' });
    expect(getDb).toHaveBeenCalledTimes(1);
  });

  it('answers 400 for a body that is not JSON', async () => {
    expect((await send('not json')).status).toBe(400);
  });

  it('answers 400 for a missing ipoId or field', async () => {
    expect((await send({ reason: 'a reason that is long enough' })).status).toBe(400);
  });
});
