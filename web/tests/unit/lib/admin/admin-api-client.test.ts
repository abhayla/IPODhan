import { describe, expect, it } from 'vitest';
import { adminErrorMessage } from '@/lib/admin/admin-api-client';

describe('adminErrorMessage', () => {
  it('keeps a string error as it is', () => {
    expect(adminErrorMessage({ error: 'Not allowed' }, 403)).toBe('Not allowed');
  });
  it('reads an object error and keeps the request id, never "[object Object]"', () => {
    const m = adminErrorMessage({ error: { code: 'BAD', message: 'Invalid request', requestId: 'r-1', timestamp: 't' } }, 400);
    expect(m).toBe('Invalid request (request r-1)');
    expect(m).not.toContain('[object');
  });
  it('falls back to the code, then to message, then to the status', () => {
    expect(adminErrorMessage({ error: { code: 'BAD' } }, 400)).toBe('BAD');
    expect(adminErrorMessage({ message: 'Saved failed' }, 500)).toBe('Saved failed');
    expect(adminErrorMessage(null, 502)).toBe('Request failed with status 502');
  });
});
