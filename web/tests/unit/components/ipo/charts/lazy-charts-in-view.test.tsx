// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, act, cleanup } from '@testing-library/react';

// A41/A48: a chart base must not start loading recharts until its box is near the viewport.
vi.mock('@/components/ipo/charts/base/LineChartBase', () => ({
  LineChartBase: () => <div data-testid="line-chart-loaded" />,
}));

vi.mock('@/components/ipo/IssueBreakdownPie', () => ({
  default: () => <div data-testid="pie-loaded" />,
}));

import { IssueBreakdownPieLazy } from '@/components/ipo/IssueBreakdownPieLazy';
import { LineChartBase } from '@/components/ipo/charts/base/lazy-charts';

type Cb = (e: Array<{ isIntersecting: boolean }>) => void;

describe('lazy chart mounts only when near the viewport', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('keeps the chart out until the box intersects, reserving its height', async () => {
    let cb: Cb = () => {};
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(c: Cb) {
          cb = c;
        }
        observe() {}
        disconnect() {}
      },
    );
    const { container } = render(<LineChartBase data={[]} height={240} {...({} as object)} />);
    expect((container.firstChild as HTMLElement).style.minHeight).toBe('240px');
    expect(screen.queryByTestId('line-chart-loaded')).toBeNull();
    act(() => cb([{ isIntersecting: false }]));
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByTestId('line-chart-loaded')).toBeNull();
    act(() => cb([{ isIntersecting: true }]));
    await waitFor(() => expect(screen.getByTestId('line-chart-loaded')).toBeTruthy());
  });

  it('mounts at once when IntersectionObserver is unavailable', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    render(<LineChartBase data={[]} {...({} as object)} />);
    await waitFor(() => expect(screen.getByTestId('line-chart-loaded')).toBeTruthy());
  });

  it('the issue breakdown pie waits for the viewport too', async () => {
    let cb: Cb = () => {};
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(c: Cb) {
          cb = c;
        }
        observe() {}
        disconnect() {}
      },
    );
    render(<IssueBreakdownPieLazy data={[]} />);
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByTestId('pie-loaded')).toBeNull();
    act(() => cb([{ isIntersecting: true }]));
    await waitFor(() => expect(screen.getByTestId('pie-loaded')).toBeTruthy());
  });
});
