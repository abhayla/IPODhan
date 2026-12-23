/**
 * E-W12-unlock-held-stamp: unlocking an IPO must release the walk's held-read stamps in the SAME
 * transaction, or the unlocked fields are not read again until the next stage change or document.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const tx = { update: vi.fn(), execute: vi.fn() };
const db = { transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)), update: vi.fn() };
const { clearHeldReadStamps } = vi.hoisted(() => ({ clearHeldReadStamps: vi.fn(async (..._args: unknown[]) => 3) }));

vi.mock('@/lib/db', () => ({ getDb: async () => db }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));
vi.mock('@ipodhan/shared/repositories/ipo-field-plan-repository', () => ({ clearHeldReadStamps }));
vi.mock('@/lib/admin/field-protection-checker', () => ({ invalidateProtectionCache: vi.fn(async () => undefined) }));
vi.mock('@/lib/services/notification-service', () => ({ sendNotification: vi.fn(async () => undefined) }));
vi.mock('@/lib/services/audit-log-service', () => ({
  logAudit: vi.fn(), AuditActionTypes: { IPO_LOCKED: 'l', IPO_UNLOCKED: 'u' }, getClientIP: () => null, getUserAgent: () => null,
}));
vi.mock('@/lib/middleware/admin-auth', () => ({
  getAdminIdentity: vi.fn(),
  withAdminAuth: (handler: unknown) => handler,
  withAdminSessionAuth: (handler: (req: Request, admin: unknown, ctx: unknown) => unknown) =>
    (req: Request, ctx: unknown) => handler(req, { adminName: 'Test Admin', adminId: 'a1' }, ctx),
}));

import { PATCH } from '@/app/api/admin/protection/ipo/[ipoId]/route';

const IPO_ID = '00000000-0000-4000-8000-000000000001';
const patch = (scraperLocked: boolean) =>
  (PATCH as unknown as (r: Request, c: unknown) => Promise<Response>)(
    new Request('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ scraperLocked }) }),
    { params: Promise.resolve({ ipoId: IPO_ID }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  tx.update.mockReturnValue({ set: () => ({ where: () => ({ returning: async () => [{ id: IPO_ID, companyName: 'Acme', scraperLocked: false, scraperLockNote: null }] }) }) });
});

describe('PATCH lock status', () => {
  it('unlock releases the held-read stamps inside the same transaction', async () => {
    const res = await patch(false);
    expect(res.status).toBe(200);
    expect(clearHeldReadStamps).toHaveBeenCalledWith(tx, IPO_ID);
  });

  it('lock releases nothing', async () => {
    const res = await patch(true);
    expect(res.status).toBe(200);
    expect(clearHeldReadStamps).not.toHaveBeenCalled();
  });
});
