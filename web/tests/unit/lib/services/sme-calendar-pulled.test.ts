import { describe, it, expect, vi } from 'vitest';
import { getSMEIPOEvents } from '@/lib/services/sme-calendar-service';

const mockFindAll = vi.fn();

vi.mock('@/lib/db/index', () => ({ db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: vi.fn(() => ({})) }));
vi.mock('@/lib/repositories/ipo-repository', () => ({
  IPORepository: vi.fn().mockImplementation(() => ({ findAll: mockFindAll })),
}));
vi.mock('@/lib/repositories/market-holiday-repository', () => ({
  MarketHolidayRepository: vi.fn().mockImplementation(() => ({ findByYear: vi.fn().mockResolvedValue([]) })),
}));
vi.mock('@/lib/services/listing-not-confirmed-rows', async (original) => ({
  ...(await original<object>()),
  loadListingNotConfirmedIds: vi.fn().mockResolvedValue(new Set()),
}));

const eventCount = async (status: string) => {
  mockFindAll.mockResolvedValue({
    data: [{ id: '1', companyName: 'Sme Co', slug: 'sme-co', segment: 'SME', status, openDate: '2025-10-06', closeDate: '2025-10-08' }],
  });
  const days = await getSMEIPOEvents(10, 2025);
  return days.reduce((n, d) => n + d.events.length, 0);
};

describe('SME calendar and pulled IPOs', () => {
  it.each(['POSTPONED', 'WITHDRAWN'])('puts no events for a %s IPO', async (status) => {
    expect(await eventCount(status)).toBe(0);
  });
  it.each(['LISTED', 'DELISTED'])('keeps the events of a %s IPO', async (status) => {
    expect(await eventCount(status)).toBe(2);
  });
});
