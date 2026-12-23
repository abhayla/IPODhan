import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NextRequest } from 'next/server';

vi.mock('@/lib/repositories/market-holiday-repository', () => ({
  MarketHolidayRepository: vi.fn().mockImplementation(() => ({ findAll: vi.fn().mockResolvedValue([]) })),
}));
vi.mock('@/lib/db', () => ({ db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ redis: {}, getRedisClient: () => ({}) }));

import { GET } from '@/app/api/market-holidays/route';
import MarketHolidaysPage from '@/app/market-holidays/page';

// E-holiday-list-wrong: the calendar stopped at 2026, so from 1 January 2027 it would have shown 2024.
describe('market holidays in a new year', () => {
  afterEach(() => vi.useRealTimers());
  const at = (iso: string) => vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date(iso));
  const status = async (year: number) =>
    (await GET(new NextRequest(`http://localhost/api/market-holidays?year=${year}`))).status;

  it('the API accepts up to next year', async () => {
    at('2026-12-23T06:00:00Z');
    expect(await status(2027)).toBe(200);
    expect(await status(2028)).toBe(400);
  });

  it('on 1 January 2027 IST the page asks for 2027 and, with no rows, says the list is awaited', async () => {
    at('2026-12-31T20:00:00Z'); // 1 Jan 2027, 01:30 IST
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ holidays: [] }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<MarketHolidaysPage />);
    expect(await screen.findByText(/2027 holiday list from NSE and BSE is awaited/)).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][0]).toContain('year=2027');
    vi.unstubAllGlobals();
  });
});
