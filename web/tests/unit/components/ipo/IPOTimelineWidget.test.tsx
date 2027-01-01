import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { IPOTimelineWidget } from '@/components/ipo/IPOTimelineWidget';
import { getCurrentMilestone } from '@/components/ipo/timeline-milestone';

const base = {
  status: 'OPEN',
  openDate: '2026-12-12',
  closeDate: '2026-12-15',
  allotmentDate: '2026-12-18',
  listingDate: '2026-12-22',
};
const at = (iso: string) => Date.parse(iso);

describe('getCurrentMilestone (IST day + bidding cut-off)', () => {
  it('close day 16:59 IST is still bidding open (11:29Z)', () => {
    expect(getCurrentMilestone(base, at('2026-12-15T11:29:00Z'))).toBe(2);
  });
  it('close day 17:01 IST reads Bidding Close (11:31Z)', () => {
    expect(getCurrentMilestone(base, at('2026-12-15T11:31:00Z'))).toBe(3);
  });
  it('honours the IPO own cut-off text', () => {
    expect(getCurrentMilestone({ ...base, upiCutoffTime: '4:00 PM on the last day' }, at('2026-12-15T10:31:00Z'))).toBe(3);
  });
  it('without a clock only the IST day applies: close day stays open, the next IST day is closed', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T11:31:00Z'));
    expect(getCurrentMilestone(base, null)).toBe(2);
    vi.setSystemTime(new Date('2026-12-15T18:30:00Z'));
    expect(getCurrentMilestone(base, null)).toBe(3);
    vi.useRealTimers();
  });
  it('allotment step is reached at 00:00 IST (18:30Z the day before), not at 05:30', () => {
    expect(getCurrentMilestone(base, at('2026-12-17T18:29:00Z'))).toBe(3);
    expect(getCurrentMilestone(base, at('2026-12-17T18:30:00Z'))).toBe(5);
  });
  it('reads ISO timestamps as their day', () => {
    expect(getCurrentMilestone({ ...base, closeDate: '2026-12-15T00:00:00.000Z' }, at('2026-12-15T11:31:00Z'))).toBe(3);
  });
  it('LISTED is always 8', () => {
    expect(getCurrentMilestone({ ...base, status: 'LISTED' }, null)).toBe(8);
  });
});

describe('IPOTimelineWidget', () => {
  afterEach(() => vi.useRealTimers());

  it('marks the Bidding Close step after the cut-off once the clock is read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T11:31:00Z'));
    const { container } = render(<IPOTimelineWidget ipo={base as never} />);
    const close = container.querySelector('[data-step="close"]');
    expect(close?.getAttribute('data-status')).toBe('current');
    expect(container.querySelector('[data-step="open"]')?.getAttribute('data-status')).toBe('completed');
  });

  it('keeps Bidding Close upcoming at 16:59 IST on the close day', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T11:29:00Z'));
    const { container } = render(<IPOTimelineWidget ipo={base as never} />);
    expect(container.querySelector('[data-step="close"]')?.getAttribute('data-status')).toBe('upcoming');
    expect(container.querySelector('[data-step="open"]')?.getAttribute('data-status')).toBe('current');
    expect(container.querySelector('[data-step="today"]')).toBeNull();
  });

  it('server render never applies the cut-off (hydration-safe first paint)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T11:31:00Z'));
    const html = renderToString(<IPOTimelineWidget ipo={base as never} />);
    expect(html).toMatch(/data-status="upcoming"[^>]*data-step="close"/);
  });
});

describe('IPOTimelineWidget summary line follows the same step as the track', () => {
  afterEach(() => vi.useRealTimers());
  const open = { ...base, status: 'OPEN' };

  it('says bidding is open at 16:59 IST on the close day', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T11:29:00Z'));
    const { container } = render(<IPOTimelineWidget ipo={open as never} />);
    expect(container.textContent).toContain('Bidding is open. Closes on');
  });

  it('says bidding is closed at 17:01 IST on the close day even though stored status is still OPEN', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T11:31:00Z'));
    const { container } = render(<IPOTimelineWidget ipo={open as never} />);
    expect(container.textContent).toContain('Bidding is closed');
    expect(container.textContent).not.toContain('Bidding is open');
  });

  it('shows the basis-of-allotment date on the Allotment step when no allotment date is stored', () => {
    const { container } = render(
      <IPOTimelineWidget
        ipo={{ ...open, allotmentDate: null } as never}
        ipoDetails={{ basisOfAllotmentDate: '2026-12-18', initiationOfRefundsDate: null, creditOfSharesDate: null }}
      />
    );
    expect(container.querySelector('[data-step="allotment"]')?.textContent).toContain('18 Dec');
  });
});

describe('IPOTimelineWidget Today row', () => {
  afterEach(() => vi.useRealTimers());
  const at = (iso: string) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(iso));
  };
  const stepsOf = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-step]')).map((e) => e.getAttribute('data-step'));

  it('sits between Opens and Closes while bidding runs, with the IST date', () => {
    at('2026-12-13T05:00:00Z');
    const { container } = render(<IPOTimelineWidget ipo={base as never} />);
    expect(stepsOf(container).slice(0, 3)).toEqual(['open', 'today', 'close']);
    expect(container.querySelector('[data-step="today"]')?.textContent).toContain('13 Dec');
    expect(container.querySelector('[data-step="today"]')?.textContent).toContain('Bidding open');
    expect(container.querySelector('[data-step="open"]')?.getAttribute('data-status')).toBe('completed');
  });

  it('is absent on the day of a step, and on the server render', () => {
    at('2026-12-15T04:00:00Z');
    expect(stepsOf(render(<IPOTimelineWidget ipo={base as never} />).container)).not.toContain('today');
    at('2026-12-13T05:00:00Z');
    expect(renderToString(<IPOTimelineWidget ipo={base as never} />)).not.toContain('data-step="today"');
  });

  it('is absent when the next step has no date yet', () => {
    at('2026-12-19T05:00:00Z');
    const noDates = { ...base, status: 'CLOSED', listingDate: null };
    const { container } = render(
      <IPOTimelineWidget
        ipo={noDates as never}
        ipoDetails={{ basisOfAllotmentDate: null, initiationOfRefundsDate: null, creditOfSharesDate: null }}
      />
    );
    expect(stepsOf(container)).not.toContain('today');
  });
});

describe('IPOTimelineWidget footnote', () => {
  const note = (props: Record<string, unknown>) =>
    renderToString(<IPOTimelineWidget ipo={base as never} {...props} />);
  it('does not send the reader to a DRHP/RHP the page does not show', () => {
    expect(note({ hasOfferDocument: false })).toContain('All dates are tentative');
    expect(note({ hasOfferDocument: false })).not.toContain('DRHP/RHP');
  });
  it('keeps the pointer when the page shows one', () => {
    expect(note({})).toContain('refer to the DRHP/RHP');
  });
});
