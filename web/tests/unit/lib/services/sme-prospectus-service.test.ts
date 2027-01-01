/**
 * Requirement 10.15: the SME prospectus list links every row to `/ipos/[slug]`, which answers 404 for a
 * row that is not an IPO. A rights issue with segment='SME' must not surface (as T-310 for mainboard).
 * The db mock does no SQL filtering, so the test reads the filter the service builds.
 */
import { describe, it, expect, vi } from 'vitest';
import { getSMEProspectusDocuments } from '@/lib/services/sme-prospectus-service';

const gates: Array<[unknown, unknown]> = [];

vi.mock('drizzle-orm', async () => {
  const actual = await vi.importActual<typeof import('drizzle-orm')>('drizzle-orm');
  return {
    ...actual,
    inArray: vi.fn((column: unknown, values: unknown) => {
      gates.push([column, values]);
      return actual.sql`true`;
    }),
  };
});

vi.mock('@/lib/db', () => {
  const chain = {
    select: vi.fn(() => chain),
    from: vi.fn(() => chain),
    leftJoin: vi.fn(() => chain),
    where: vi.fn(() => chain),
    orderBy: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    offset: vi.fn(() => Promise.resolve([])),
  };
  return {
    db: chain,
    ipos: { segment: 'segment', companyName: 'companyName', offeringType: 'offeringType', listingExchanges: 'listingExchanges' },
    documents: {},
  };
});

describe('getSMEProspectusDocuments', () => {
  it('lists IPO rows only', async () => {
    await getSMEProspectusDocuments();
    expect(gates).toContainEqual(['offeringType', ['IPO']]);
  });
});
