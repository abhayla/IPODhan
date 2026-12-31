import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import AuditLogPage from '@/app/admin/(protected)/audit/page';

const adminGet = vi.fn();
vi.mock('@/lib/admin/admin-api-client', () => ({ adminGet: (...a: unknown[]) => adminGet(...a), adminFetch: vi.fn() }));

const entry = (id: string, extra: Record<string, unknown>) => ({
  id, timestamp: '2026-12-31T10:00:00Z', adminUser: 'github:tester', actionType: 'Field Updated', companyName: 'X Ltd',
  companySlug: 'x-ltd', tableName: 'ipos', fieldName: 'lotSize', oldValue: '140', newValue: '142', ipAddress: null,
  success: true, errorMessage: null, details: null, ...extra,
});
const show = (logs: unknown[]) => {
  adminGet.mockResolvedValue({
    success: true, data: logs, filters: { adminUsers: [], actionTypes: [] },
    pagination: { page: 1, limit: 50, total: logs.length, totalPages: 1, hasNext: false, hasPrev: false },
  });
  return render(<AuditLogPage />);
};

describe('admin audit list: a correction shows its proof and cause row (requirement 13.1)', () => {
  beforeEach(() => adminGet.mockReset());
  afterEach(cleanup);

  it('shows old value, new value, proof link, cause row, reason and exception', async () => {
    show([entry('a', { details: { evidence: 'https://www.bseindia.com/n', causeRow: 'E-c21', noFixReason: 'fix not live in time', exception: 'coordinator allows it' } })]);
    expect((await screen.findByRole('link', { name: 'https://www.bseindia.com/n' })).getAttribute('href')).toBe('https://www.bseindia.com/n');
    for (const text of ['140', '142', 'E-c21', 'fix not live in time', 'coordinator allows it']) expect(screen.getByText(text)).toBeTruthy();
  });

  it('shows blank for an emptied value', async () => {
    show([entry('b', { newValue: null })]);
    expect(await screen.findByText('blank')).toBeTruthy();
    expect(screen.getByText('140')).toBeTruthy();
  });

  it('never links a proof that is not an https address', async () => {
    show([entry('c', { details: { evidence: 'javascript:alert(1)' } })]);
    expect(await screen.findByText('javascript:alert(1)')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'javascript:alert(1)' })).toBeNull();
  });

  it('leaves an old entry without these details as before', async () => {
    show([entry('d', {}), entry('e', { oldValue: null, newValue: null, fieldName: 'isLocked' })]);
    expect(await screen.findByText('isLocked')).toBeTruthy();
    for (const label of ['Proof:', 'Cause row:', 'No fix in time:', 'Exception:', 'blank']) expect(screen.queryByText(label)).toBeNull();
  });
});
