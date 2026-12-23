/**
 * E-history-pagination: on /history the page number, Previous and Next buttons did nothing,
 * because the page's handler only scrolled and never changed the page in the filter state.
 * Drives the real content component inside the real filter provider.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  usePathname: () => '/history',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/history/HistoricalFilters', () => ({ HistoricalFilters: () => null }));
vi.mock('@/components/history/HistoricalSearchBar', () => ({ HistoricalSearchBar: () => null }));
vi.mock('@/components/history/HistoricalIPOTable', () => ({ HistoricalIPOTable: () => null }));

import { HistoricalFiltersProvider } from '@/contexts/HistoricalFiltersContext';
import { HistoricalIPOsContent } from '@/app/history/HistoricalIPOsContent';

const rows = [{ id: '1' }] as never;
const pageOf = (page: number) => ({ page, limit: 20, total: 440, hasMore: page < 22 });
const fetchMock = vi.fn();

function renderPage() {
  render(
    <HistoricalFiltersProvider>
      <HistoricalIPOsContent
        availableSectors={[]}
        availableYears={[]}
        initialData={rows}
        initialPagination={pageOf(1)}
      />
    </HistoricalFiltersProvider>
  );
}

const requestedPage = () =>
  new URL(fetchMock.mock.calls.at(-1)![0], 'http://x').searchParams.get('page');

describe('/history paging', () => {
  beforeEach(() => {
    push.mockClear();
    fetchMock.mockReset().mockImplementation(async (url: string) => {
      const page = Number(new URL(url, 'http://x').searchParams.get('page'));
      return { ok: true, json: async () => ({ data: rows, pagination: pageOf(page) }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('scrollTo', vi.fn());
    window.history.replaceState(null, '', '/history');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a page number button loads that page and puts it in the URL', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(requestedPage()).toBe('2');
    expect(push).toHaveBeenCalledWith('/history?page=2', { scroll: false });
  });

  it('Next loads the following page', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(requestedPage()).toBe('2');
  });

  it('the browser Back button returns to the page named in the URL', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    window.history.replaceState(null, '', '/history');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(requestedPage()).toBe('1');
  });
});
