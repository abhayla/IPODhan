/** E-protect-button-does-nothing: the names the dynamic page sends reach the write, and storing nothing is not success. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const save = vi.hoisted(() => vi.fn());
vi.mock('@/lib/middleware/admin-auth', () => ({
  withAdminSessionAuth: (handler: any) => (req: unknown) => handler(req, { adminName: 'a', adminId: 'b' }),
}));
vi.mock('@/lib/admin/admin-field-save', () => ({ saveAdminFieldValue: save, unprotectGoneResponse: vi.fn() }));
vi.mock('@/lib/db', () => ({ getDb: async () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }) }) }));
vi.mock('@/lib/admin/field-protection-checker', () => ({ invalidateProtectionCacheForIpo: async () => undefined }));
vi.mock('@/lib/services/notification-service', () => ({ sendNotification: async () => undefined }));

import { POST } from '@/app/api/admin/protection/fields/bulk/route';

const press = async (tableName: string, fieldName: string) => {
  const res = await (POST as any)(
    new NextRequest('http://test/bulk', {
      method: 'POST',
      body: JSON.stringify({ ipoId: 'i', tableName, fieldNames: [fieldName], versions: { [fieldName]: 't' }, isProtected: true }),
    })
  );
  return { status: res.status, body: await res.json() };
};

describe('bulk protect', () => {
  beforeEach(() => save.mockReset());

  it.each([
    ['ipos', 'lot_size', 'ipos', 'lotSize'],
    ['financialData', 'revenue_fy2024', 'financial_data', 'revenueFy2024'],
    ['listingPerformance', 'issue_price', 'listing_performance', 'issuePrice'],
  ])('%s.%s is written as %s.%s with the page token', async (table, field, sqlTable, property) => {
    save.mockResolvedValue({ kind: 'OK', version: 'v2' });
    const out = await press(table, field);
    expect(save.mock.calls[0]![0]).toMatchObject({ tableName: sqlTable, fieldName: property, expectedVersion: 't' });
    expect(out.body.data.saved).toEqual([{ fieldName: field, version: 'v2' }]);
  });

  it('a refused press is not a success and names the field', async () => {
    save.mockResolvedValue({ kind: 'INVALID', reason: 'no value to hold' });
    const out = await press('ipos', 'isin');
    expect([out.status, out.body.success]).toEqual([400, false]);
    expect(out.body.error).toContain('isin: no value to hold');
  });
});
