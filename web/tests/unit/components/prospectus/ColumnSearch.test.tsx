/**
 * The prospectus company box must not rewrite the address by itself: doing so
 * removed ?page=2 (row E-unstable-search-tests).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ColumnSearch } from '@/components/prospectus/ColumnSearch';

const wait = (ms = 400) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('ColumnSearch text box', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reports nothing when the page opens', async () => {
    const onChange = vi.fn();
    render(<ColumnSearch type="text" value="" onChange={onChange} />);
    await wait(1000);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports the typed text once, after the pause', async () => {
    const onChange = vi.fn();
    render(<ColumnSearch type="text" value="" onChange={onChange} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'abc' } });
    await wait(100);
    expect(onChange).not.toHaveBeenCalled();
    await wait();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('abc');
  });

  it('reports the text again when another click replaces it on the way', async () => {
    const onChange = vi.fn();
    const box = (addressKey: string) => (
      <ColumnSearch type="text" value="" addressKey={addressKey} onChange={onChange} />
    );
    const { rerender } = render(box(''));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'abc' } });
    await wait();
    rerender(box('page=2'));
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith('abc');
  });

  it('keeps newer letters when the older value comes back from the address', async () => {
    const onChange = vi.fn();
    const { rerender } = render(<ColumnSearch type="text" value="" onChange={onChange} />);
    const box = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'ab' } });
    await wait();
    fireEvent.change(box, { target: { value: 'abcd' } });
    rerender(<ColumnSearch type="text" value="ab" onChange={onChange} />);
    expect(box.value).toBe('abcd');
  });
});
