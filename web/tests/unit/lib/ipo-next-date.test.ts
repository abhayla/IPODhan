import { describe, it, expect } from 'vitest';
import { nextDateLabel } from '@/lib/utils/ipo-next-date';

const base = { openDate: '2026-12-17', closeDate: '2026-12-21', allotmentDate: '2026-12-22', listingDate: '2026-12-24' };

describe('nextDateLabel', () => {
  it('picks the date that matters for each stage', () => {
    expect(nextDateLabel({ ...base, status: 'UPCOMING' })).toBe('Opens 17 Dec');
    expect(nextDateLabel({ ...base, status: 'OPEN' })).toBe('Closes 21 Dec');
    expect(nextDateLabel({ ...base, status: 'CLOSED' })).toBe('Allotment 22 Dec');
    expect(nextDateLabel({ ...base, status: 'LISTED' })).toBeNull();
  });
  it('returns null when the date is not declared, never a guess', () => {
    expect(nextDateLabel({ ...base, status: 'CLOSED', allotmentDate: null })).toBeNull();
    expect(nextDateLabel({ ...base, status: 'WITHDRAWN' })).toBeNull();
  });
});
