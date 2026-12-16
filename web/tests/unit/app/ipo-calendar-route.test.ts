import { describe, it, expect, vi, beforeEach } from 'vitest';

const findBySlug = vi.fn();
const findRedirectSlug = vi.fn();

vi.mock('@/lib/db/index', () => ({ db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));
vi.mock('@/lib/repositories/ipo-repository', () => ({
  IPORepository: class {
    findBySlug = findBySlug;
    findRedirectSlug = findRedirectSlug;
  },
}));

import { GET } from '@/app/ipos/[slug]/calendar.ics/route';

const call = (slug: string) => GET({} as never, { params: Promise.resolve({ slug }) });

const ipo = (over: Record<string, unknown> = {}) => ({
  slug: 'acme-ltd',
  companyName: 'Acme Ltd',
  offeringType: 'IPO',
  status: 'UPCOMING',
  openDate: '2026-12-18',
  closeDate: '2026-12-22',
  allotmentDate: null,
  listingDate: null,
  ipoDetails: null,
  ...over,
});

describe('GET /ipos/[slug]/calendar.ics', () => {
  beforeEach(() => {
    findBySlug.mockReset();
    findRedirectSlug.mockReset();
  });

  it('answers 200 text/calendar with CANCELLED events for a withdrawn IPO (not 404)', async () => {
    findBySlug.mockResolvedValue(ipo({ status: 'WITHDRAWN' }));
    const res = await call('acme-ltd');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/calendar');
    const body = await res.text();
    expect(body.match(/STATUS:CANCELLED/g)).toHaveLength(2);
    expect(body).toContain('DTSTART;VALUE=DATE:20261218');
    expect(body).toContain('SUMMARY:Withdrawn: Acme Ltd IPO opens');
  });

  it('redirects a retired slug to the current feed with a 308', async () => {
    findBySlug.mockResolvedValue(null);
    findRedirectSlug.mockResolvedValue('acme-limited');
    const res = await call('acme-ltd');
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toContain('/ipos/acme-limited/calendar.ics');
  });

  it('answers 404 for an unknown slug and for a non-IPO offering', async () => {
    findBySlug.mockResolvedValue(null);
    findRedirectSlug.mockResolvedValue(null);
    expect((await call('nope')).status).toBe(404);
    findBySlug.mockResolvedValue(ipo({ offeringType: 'NCD' }));
    expect((await call('acme-ncd')).status).toBe(404);
  });

  it('sends only the stored dates for a live IPO', async () => {
    findBySlug.mockResolvedValue(ipo());
    const body = await (await call('acme-ltd')).text();
    expect(body).toContain('DTSTART;VALUE=DATE:20261218');
    expect(body).not.toContain('STATUS:CANCELLED');
    expect(body.match(/BEGIN:VEVENT/g)).toHaveLength(2);
  });
});
