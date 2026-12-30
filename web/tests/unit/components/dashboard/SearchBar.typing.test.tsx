/**
 * The search box must never lose what the reader typed (row E-unstable-search-tests).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { SearchBar } from '@/components/dashboard/SearchBar';

const mockPush = vi.fn();
let mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => '/dashboard',
  useSearchParams: () => mockSearchParams,
}));

vi.mock('@/lib/search-history', () => ({
  saveSearch: vi.fn(),
  getRecentSearches: vi.fn(() => []),
}));

const box = () => screen.getByRole('searchbox') as HTMLInputElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const wait = (ms = 400) => act(() => vi.advanceTimersByTimeAsync(ms));
const pushed = () => mockPush.mock.calls.map((call) => call[0] as string);

describe('SearchBar keeps what the reader typed', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mockSearchParams = new URLSearchParams();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes nothing to the address when the page opens', async () => {
    mockSearchParams = new URLSearchParams('page=2');
    render(<SearchBar />);
    await wait(1000);
    expect(pushed()).toEqual([]);
  });

  it('keeps a single letter through a pause', async () => {
    render(<SearchBar />);
    type('t');
    await wait();
    expect(box().value).toBe('t');
    expect(pushed()).toEqual([]);
  });

  it('keeps newer letters when a slow answer for older ones arrives', async () => {
    const { rerender } = render(<SearchBar />);
    type('te');
    await wait();
    type('tech');
    mockSearchParams = new URLSearchParams('search=te&page=1');
    rerender(<SearchBar />);
    expect(box().value).toBe('tech');
    await wait();
    expect(pushed().at(-1)).toBe('/dashboard?search=tech&page=1');
  });

  it('follows the address on Back instead of searching again', async () => {
    mockSearchParams = new URLSearchParams('search=tech');
    const { rerender } = render(<SearchBar />);
    mockSearchParams = new URLSearchParams();
    rerender(<SearchBar />);
    await wait();
    expect(box().value).toBe('');
    expect(pushed()).toEqual([]);
  });

  it('keeps the search of a shared or reloaded link', async () => {
    mockSearchParams = new URLSearchParams('search=tech&page=1');
    render(<SearchBar />);
    await wait(1000);
    expect(box().value).toBe('tech');
    expect(pushed()).toEqual([]);
  });

  it('sends the search again when a filter click replaces it on the way', async () => {
    const { rerender } = render(<SearchBar />);
    type('adv');
    await wait();
    mockSearchParams = new URLSearchParams('segment=MAINBOARD&page=1');
    rerender(<SearchBar />);
    expect(box().value).toBe('adv');
    expect(pushed().at(-1)).toBe('/dashboard?segment=MAINBOARD&page=1&search=adv');
  });

  it('lets Back win over a search still on the way', async () => {
    mockSearchParams = new URLSearchParams('page=2');
    const { rerender } = render(<SearchBar />);
    type('adv');
    await wait();
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    mockSearchParams = new URLSearchParams();
    rerender(<SearchBar />);
    await wait();
    expect(box().value).toBe('');
    expect(pushed()).toHaveLength(1);
  });

  it('searches for text typed before the page was ready', async () => {
    const container = document.createElement('div');
    container.innerHTML = renderToString(<SearchBar />);
    document.body.appendChild(container);
    container.querySelector('input')!.value = 'tech';

    let root!: Root;
    await act(async () => {
      root = hydrateRoot(container, <SearchBar />);
    });
    await wait();

    expect(container.querySelector('input')!.value).toBe('tech');
    expect(pushed()).toEqual(['/dashboard?search=tech&page=1']);

    act(() => root.unmount());
    container.remove();
  });
});
