import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ getDb: () => ({}) }));

import { NextRequest } from 'next/server';
import { getClientIP } from '@/lib/services/audit-log-service';
import { adminWriteAuditEntry } from '@/lib/admin/admin-write-audit';

const req = (headers: Record<string, string>) => new NextRequest('http://localhost/x', { headers });
const admin = { adminId: 'a1', adminName: 'Admin' };
const args = { actionType: 'UPDATE', action: 'save', entryPoint: 'test' } as never;

describe('audit rows record an address the caller did not write', () => {
  it('audit-log-service getClientIP: trusted header, then last hop, never the first entry', () => {
    expect(getClientIP(req({ 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': '6.6.6.6, 9.9.9.9' }))).toBe('198.51.100.7');
    expect(getClientIP(req({ 'x-forwarded-for': '6.6.6.6, 9.9.9.9' }))).toBe('9.9.9.9');
    expect(getClientIP(req({}))).toBeUndefined();
  });

  it('admin-write-audit entry takes the same address (last hop when no trusted header)', () => {
    expect(adminWriteAuditEntry(admin, req({ 'x-real-ip': '10.0.0.1', 'x-forwarded-for': '6.6.6.6' }), args).ipAddress).toBe('10.0.0.1');
    expect(adminWriteAuditEntry(admin, req({ 'x-forwarded-for': '6.6.6.6, 9.9.9.9' }), args).ipAddress).toBe('9.9.9.9');
    expect(adminWriteAuditEntry(admin, req({}), args).ipAddress).toBeUndefined();
  });
});
