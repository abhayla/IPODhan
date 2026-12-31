/**
 * Unit tests for StatusDot's accessible-name contract (#107).
 *
 * Class: any aria-labelled decorative element nested inside an
 * already-labeled interactive element (a Link/button) pollutes that
 * element's accessible name. StatusDot is nested inside the company
 * `<Link>` in both IPOListTable and ListingIndexClient — `decorative`
 * MUST be passed there so the dot contributes no accessible name.
 *
 * Round-1 review finding: making the dot decorative fixed the link's
 * accessible name but, combined with the standalone Status column being
 * `hidden md:table-cell` (out of the a11y tree below md), left mobile
 * screen-reader users with NO status announcement for the row at all.
 * `StatusSrLabel` (rendered as a sibling OUTSIDE the Link) is the fix —
 * covered below alongside the row-level "both must hold at once" case.
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import Link from 'next/link';
import { StatusDot, StatusSrLabel, getDisplayStatus } from '@/components/listing/ipo-status';

const openIpo = {
  openDate: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
  closeDate: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
  status: 'OPEN',
};

describe('StatusDot accessible name (#107)', () => {
  it('decorative: nested inside a Link, the link keeps the company name as its exact accessible name', () => {
    render(
      <Link href="/ipos/acme">
        <StatusDot ipo={openIpo} decorative />
        Acme Corp
      </Link>
    );
    // exact match — no "Open " prefix leaking into the accessible name
    expect(screen.getByRole('link', { name: 'Acme Corp' })).toBeInTheDocument();
  });

  it('decorative: is aria-hidden and carries no aria-label', () => {
    render(<StatusDot ipo={openIpo} decorative />);
    const dot = document.querySelector('span[title="Open"]');
    expect(dot).toHaveAttribute('aria-hidden', 'true');
    expect(dot).not.toHaveAttribute('aria-label');
  });

  it('non-decorative (default/standalone use): still carries its own aria-label', () => {
    render(<StatusDot ipo={openIpo} />);
    expect(screen.getByLabelText('Open')).toBeInTheDocument();
  });
});

describe('StatusSrLabel + decorative StatusDot together (round-1 review on #107)', () => {
  it('the link name is exactly the company name AND the row status is present in the accessible tree', () => {
    render(
      <div>
        <StatusSrLabel ipo={openIpo} />
        <Link href="/ipos/acme">
          <StatusDot ipo={openIpo} decorative />
          Acme Corp
        </Link>
      </div>
    );

    // (a) the link's accessible name carries no status-word prefix/pollution
    expect(screen.getByRole('link', { name: 'Acme Corp' })).toBeInTheDocument();
    // (b) the status label is still present in the accessible tree for the
    // row (sr-only, not aria-hidden/display:none) — a screen reader on
    // mobile hears it even though it renders no visible text.
    expect(screen.getByText('Open')).toBeInTheDocument();
  });

  it('is visually hidden (sr-only) so it adds no visible text', () => {
    render(<StatusSrLabel ipo={openIpo} />);
    expect(screen.getByText('Open')).toHaveClass('sr-only');
  });

  it('carries md:hidden so it drops out at the breakpoint the visible Status column appears, avoiding a double announcement', () => {
    render(<StatusSrLabel ipo={openIpo} />);
    expect(screen.getByText('Open')).toHaveClass('md:hidden');
  });
});

// #983 / OD-132 (review round 1 on PR #1170): a delisted company must not read as 'Closed'.
describe('DELISTED display (#983)', () => {
  const delisted = { openDate: '2020-01-01', closeDate: '2020-01-05', status: 'DELISTED' };

  it('derives its own Delisted status and label', () => {
    expect(getDisplayStatus(delisted)).toEqual({ status: 'delisted', label: 'Delisted' });
  });

  it("renders Delisted as the dot's accessible name", () => {
    render(<StatusDot ipo={delisted} />);
    expect(screen.getByLabelText('Delisted')).toBeTruthy();
  });
});

// E-status-closeday-tz (OD-220): the label turns Closed at the bidding cut-off of the close day, in IST, whatever the
// viewer's time zone. The stored status stays OPEN to day end; only the label moves.
describe('getDisplayStatus at the bidding cut-off (OD-220)', () => {
  const ipo = { openDate: '2026-12-11', closeDate: '2026-12-15', status: 'OPEN' };
  const at = (iso: string) => new Date(iso).getTime();

  it.each([
    ['00:00 IST on the close day (18:30Z the day before)', '2026-12-14T18:30:00Z', 'Closing soon'],
    ['14:03 IST on the close day', '2026-12-15T08:33:00Z', 'Closing soon'],
    ['16:59 IST on the close day', '2026-12-15T11:29:00Z', 'Closing soon'],
    ['17:00 IST on the close day', '2026-12-15T11:30:00Z', 'Closed'],
    ['23:15 IST on the close day (Abhay report, Atomberg)', '2026-12-15T17:45:00Z', 'Closed'],
    ['23:59 IST on the close day', '2026-12-15T18:29:00Z', 'Closed'],
    ['00:00 IST the day after (stored status CLOSED then)', '2026-12-15T18:30:00Z', 'Closed'],
  ])('%s reads %s', (_l, iso, label) => {
    const stored = iso >= '2026-12-15T18:30:00Z' ? { ...ipo, status: 'CLOSED' } : ipo;
    expect(getDisplayStatus(stored, at(iso)).label).toBe(label);
  });

  it('without a clock only the IST day rule applies (server render and first client render agree)', () => {
    expect(getDisplayStatus({ ...ipo, closeDate: '2099-01-02', openDate: '2000-01-01' }).label).toBe('Open');
  });

  it("an IPO's own upi_cutoff_time wins over the 17:00 default", () => {
    const own = { ...ipo, upiCutoffTime: '4:30 PM' };
    expect(getDisplayStatus(own, at('2026-12-15T10:59:00Z')).label).toBe('Closing soon');
    expect(getDisplayStatus(own, at('2026-12-15T11:00:00Z')).label).toBe('Closed');
  });

  it('withdrawn and postponed issues keep their own label after the cut-off', () => {
    expect(getDisplayStatus({ ...ipo, status: 'WITHDRAWN' }, at('2026-12-15T12:00:00Z')).label).toBe('Withdrawn');
    expect(getDisplayStatus({ ...ipo, status: 'POSTPONED' }, at('2026-12-15T12:00:00Z')).label).toBe('Postponed');
  });

  it('a full ISO close date is read by its date part', () => {
    const iso = { ...ipo, openDate: '2026-12-11T00:00:00.000Z', closeDate: '2026-12-15T00:00:00.000Z' };
    expect(getDisplayStatus(iso, at('2026-12-15T11:30:00Z')).label).toBe('Closed');
  });
});

describe('IpoStatusChip clock (OD-220): first render is the day rule, then the cut-off applies', () => {
  it('server and first client render show Closing soon; after mount at 17:01 IST it shows Closed', async () => {
    const { vi } = await import('vitest');
    const { renderToString } = await import('react-dom/server');
    const { IpoStatusChip } = await import('@/components/listing/ipo-status');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-15T11:31:00Z'));
      const ipo = { openDate: '2026-12-11', closeDate: '2026-12-15', status: 'OPEN' };
      expect(renderToString(<IpoStatusChip ipo={ipo} />)).toContain('Closing soon');
      render(<IpoStatusChip ipo={ipo} />);
      expect(await screen.findByText('Closed')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('requirement 9.3: the label never says open after bidding has ended', () => {
  const row = { openDate: '2026-12-13', closeDate: '2026-12-15', status: 'OPEN' };

  it('a stale status job: stored OPEN the day after the close day reads Closed', () => {
    expect(getDisplayStatus(row, Date.parse('2026-12-16T03:00:00Z')).status).toBe('closed');
  });

  it('a row served as CLOSED on its close day reads Closed before the browser clock is read', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-15T11:31:00Z'));
      expect(getDisplayStatus({ ...row, status: 'CLOSED' }).status).toBe('closed');
    } finally {
      vi.useRealTimers();
    }
  });
});
