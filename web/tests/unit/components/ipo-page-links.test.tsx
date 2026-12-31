/**
 * Requirement 10.15: no link leads to a missing page. `/ipos/[slug]` answers 404 for every row that is
 * not an IPO (OD-140), so no list may link such a row's name, in the page or in its search-engine data.
 */
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { OFSTable } from '@/components/ofs/OFSTable';
import { NCDTable } from '@/components/ncd/NCDTable';
import { RightsIssuesTabs } from '@/components/rights/RightsIssuesTabs';
import { IPOListingsTable } from '@/components/listings/IPOListingsTable';
import { generateIPOListingSchema } from '@/lib/seo/structured-data';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/',
}));
vi.mock('@/hooks/useAdminSession', () => ({ useAdminSession: () => ({ isAdmin: false, loading: false }) }));

const base = {
  id: '1', companyName: 'Acme Co', slug: 'acme-co', segment: 'MAINBOARD', status: 'CLOSED',
  openDate: '2026-06-01', closeDate: '2026-06-02', nonRetailDate: '2026-06-01', retailDate: '2026-06-02',
  listingDate: '2026-06-05', issuePrice: 100, issueSize: '300', updatedAt: '2026-06-01T10:00:00.000Z',
};
const pageLinks = (c: HTMLElement) => c.querySelectorAll('a[href="/ipos/acme-co"]').length;
const row = (offeringType: string) => ({ ...base, offeringType }) as never;

describe('rows without an IPO page are not linked', () => {
  it.each([
    ['OFS', () => <OFSTable ofsIssues={[row('OFS')]} />],
    ['NCD', () => <NCDTable ncdIssues={[row('NCD')]} />],
    ['RIGHTS', () => <RightsIssuesTabs upcomingRights={[row('RIGHTS')]} liveRights={[]} />],
    ['FPO listings', () => <IPOListingsTable data={[row('FPO')]} />],
  ])('%s', (_name, ui) => {
    const { container } = render(ui());
    expect(container.textContent).toContain('Acme Co');
    expect(pageLinks(container)).toBe(0);
  });

  it('an IPO row keeps its link', () => {
    expect(pageLinks(render(<IPOListingsTable data={[row('IPO')]} />).container)).toBe(1);
  });

  it('search-engine list data carries a page address only for an IPO', () => {
    const items = generateIPOListingSchema([
      { companyName: 'Acme', slug: 'acme-co', segment: 'MAINBOARD', offeringType: 'OFS' },
      { companyName: 'Beta', slug: 'beta', segment: 'SME', offeringType: 'IPO' },
    ]).itemListElement as Array<{ item: { url?: string } }>;
    expect(items[0].item.url).toBeUndefined();
    expect(items[1].item.url).toContain('/ipos/beta');
  });
});
