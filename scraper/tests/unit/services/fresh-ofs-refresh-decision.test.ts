import { describe, it, expect } from 'vitest';
import { shouldRefreshOwnSplit } from '../../../src/services/fresh-ofs-refresh-decision.js';

const base = { stored: { fresh: '9250000000', ofs: '3000000000' }, report: { fresh: '9250000000', ofs: '1750000000' }, status: 'UPCOMING', ownFill: true };

describe('shouldRefreshOwnSplit (OD-180 answer states)', () => {
  it('refreshes an own-fill pair that Chittorgarh revised while UPCOMING, OPEN or CLOSED', () => {
    for (const status of ['UPCOMING', 'OPEN', 'CLOSED']) expect(shouldRefreshOwnSplit({ ...base, status })).toBe('REFRESH');
  });
  it('keeps and records (OD-75) when LISTED, WITHDRAWN, other or unknown', () => {
    for (const status of ['LISTED', 'WITHDRAWN', 'XYZ', null, undefined]) expect(shouldRefreshOwnSplit({ ...base, status })).toBe('KEEP_LISTED');
  });
  it('never touches a pair that is not the fill\'s own write', () => {
    expect(shouldRefreshOwnSplit({ ...base, ownFill: false })).toBe('KEEP');
  });
  it('does not flap: 0.4% of the report total is kept, 0.6% is refreshed', () => {
    const total = 10_000_000_000;
    const at = (frac: number) => ({ ...base, stored: { fresh: '9250000000', ofs: String(750_000_000 + frac * total) }, report: { fresh: '9250000000', ofs: '750000000' } });
    expect(shouldRefreshOwnSplit(at(0.004))).toBe('KEEP');
    expect(shouldRefreshOwnSplit(at(0.006))).toBe('REFRESH');
  });
  it('abstains on a null, empty or non-positive report (OD-60)', () => {
    expect(shouldRefreshOwnSplit({ ...base, report: { fresh: null, ofs: '1' } })).toBe('KEEP');
    expect(shouldRefreshOwnSplit({ ...base, report: { fresh: '', ofs: '1' } })).toBe('KEEP');
    expect(shouldRefreshOwnSplit({ ...base, report: { fresh: '0', ofs: '0' } })).toBe('KEEP');
  });
  it('a zero report leg that differs from the stored leg is no answer, but an equal zero leg is not a difference (fresh-only issue)', () => {
    expect(shouldRefreshOwnSplit({ ...base, report: { fresh: '0', ofs: '1750000000' } })).toBe('KEEP');
    const pureOfs = { stored: { fresh: '0', ofs: '3000000000' }, report: { fresh: '0', ofs: '1750000000' }, status: 'UPCOMING', ownFill: true };
    expect(shouldRefreshOwnSplit(pureOfs)).toBe('REFRESH');
  });
  it('keeps a matching pair', () => {
    expect(shouldRefreshOwnSplit({ ...base, stored: { fresh: '9250000000', ofs: '1750000000' } })).toBe('KEEP');
  });
});
