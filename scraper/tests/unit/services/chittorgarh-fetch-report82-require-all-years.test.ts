import { describe, it, expect, vi } from 'vitest';

const merged = vi.hoisted(() => vi.fn());
vi.mock('../../../src/scrapers/chittorgarh-scraper.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/scrapers/chittorgarh-scraper.js')>()),
  fetchReport82Merged: merged,
}));

import { fetchReport82 } from '../../../src/services/chittorgarh-issue-type-job.js';

describe('fetchReport82 requireAllYears', () => {
  it('keeps the current-year rows by default when a prior year failed', async () => {
    merged.mockResolvedValue({ reportTableData: [{ a: 1 }], priorYearsFailed: [2026] });
    expect(await fetchReport82()).toHaveLength(1);
  });

  it('throws when a prior year failed and every year is required', async () => {
    merged.mockResolvedValue({ reportTableData: [{ a: 1 }], priorYearsFailed: [2026] });
    await expect(fetchReport82({ requireAllYears: true })).rejects.toThrow(/prior-year read failed for 2026/);
  });

  it('returns the rows when every year was read', async () => {
    merged.mockResolvedValue({ reportTableData: [{ a: 1 }, { b: 2 }] });
    expect(await fetchReport82({ requireAllYears: true })).toHaveLength(2);
  });
});
