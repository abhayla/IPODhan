'use client';

/**
 * IPO display-status derivation + status chip (spec G6).
 *
 * One status system shared across listing tables: Open = green dot,
 * Closing soon = amber, Upcoming = accent blue, Closed/Listed = muted.
 */

import { useSyncExternalStore } from 'react';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { biddingEnded } from '@ipodhan/shared/utils/bidding-cutoff';
import { readerStatus } from '@/lib/utils/reader-status';

export type DisplayStatus =
  | 'open'
  | 'closingSoon'
  | 'upcoming'
  | 'closed'
  | 'listed'
  | 'withdrawn'
  | 'postponed'
  | 'delisted'
  | 'unconfirmed';

/** Minimal shape needed to derive a status — satisfied by both IPO rows and the
 * lighter HomeIPOTableData. */
export interface StatusInput {
  openDate: string | null;
  closeDate: string | null;
  status: string;
  /** ipo_details.upi_cutoff_time when the payload carries it; the 17:00 IST default otherwise. */
  upiCutoffTime?: string | null;
  /** OD-234: NSE and BSE both answered "not listed" for this stored LISTED row. */
  listingNotConfirmed?: boolean;
}

// E-status-closeday-tz (OD-220): the label turns Closed at the bidding cut-off of the close day. The clock is read
// only in the browser, after hydration, so the server render and the first client render agree: until `now` is a
// number, getDisplayStatus applies the IST day rule only. One shared 60 s ticker serves every chip on the page.
const tickListeners = new Set<() => void>();
let tickTimer: ReturnType<typeof setInterval> | null = null;
const subscribeToTick = (cb: () => void) => {
  tickListeners.add(cb);
  if (!tickTimer) tickTimer = setInterval(() => tickListeners.forEach((l) => l()), 60_000);
  return () => {
    tickListeners.delete(cb);
    if (tickListeners.size === 0 && tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  };
};
const minuteNow = () => Math.floor(Date.now() / 60_000) * 60_000;

/**
 * null on the server and on the first client render, then the current minute (ms), refreshed every 60 s.
 * The first client render agrees with the server only while both are on the same IST day (both use the day rule);
 * a page cached on an earlier IST day can differ at the day boundary and log a recoverable mismatch. The hook switches
 * to the client clock right after hydration (not on the 60 s tick); the detail timeline remounts its track then, other
 * components just re-render.
 */
export function useCutoffNow(): number | null {
  return useSyncExternalStore<number | null>(subscribeToTick, minuteNow, () => null);
}

/** The served status, turned Closed on the reader's clock once bidding has ended (requirement 9.3). */
export function useReaderStatus<S extends string>(
  status: S,
  closeDate?: string | Date | null,
  upiCutoffTime?: string | null,
): S | 'CLOSED' {
  const now = useCutoffNow();
  return now == null ? status : readerStatus(status, closeDate ? String(closeDate).slice(0, 10) : null, now, upiCutoffTime);
}

interface StatusMeta {
  status: DisplayStatus;
  label: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayNumber = (day: string): number => {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
};

/**
 * Derive the display status from dates + stored status.
 * Dates decide "open"/"closing soon" (they are the ground truth for an active
 * window); the stored status decides upcoming/listed/closed.
 *
 * Days are IST market dates, never the browser's zone. When `nowMs` is a number, an IPO whose close day is today
 * reads Closed from the bidding cut-off (17:00 IST by default, or its own upi_cutoff_time); the stored status stays
 * OPEN until the day ends (OD-220). Without `nowMs` only the day rule applies.
 */
export function getDisplayStatus(ipo: StatusInput, nowMs?: number | null): StatusMeta {
  const today = istDayIso(new Date(nowMs ?? Date.now()));

  // I4 / W-41: a pulled issue is checked BEFORE the dates. Its bidding window
  // still exists and still passes, so date-first logic would label a withdrawn
  // IPO "Open" during its old window and "Closed" after it — telling the reader
  // it is a live/completed issue when it will never happen.
  const stored = (ipo.status || '').toUpperCase();
  if (stored === 'WITHDRAWN') return { status: 'withdrawn', label: 'Withdrawn' };
  if (stored === 'POSTPONED') return { status: 'postponed', label: 'Postponed' };
  // #983 / OD-132: a delisted company is no longer traded; never show it as 'Closed' or 'Listed'.
  if (stored === 'DELISTED') return { status: 'delisted', label: 'Delisted' };
  if (ipo.listingNotConfirmed) return { status: 'unconfirmed', label: 'Listing not confirmed' };

  // Requirement 9.3: a stored OPEN past its close (the status job has not run yet), and, until the browser clock is
  // read, a row the server already served as CLOSED on its close day, never read as open from the dates.
  const closeOn = ipo.closeDate ? String(ipo.closeDate).slice(0, 10) : null;
  if (closeOn && ((stored === 'OPEN' && today > closeOn) || (nowMs == null && stored === 'CLOSED' && today === closeOn))) {
    return { status: 'closed', label: 'Closed' };
  }

  if (ipo.openDate && ipo.closeDate) {
    const openDay = String(ipo.openDate).slice(0, 10);
    const closeDay = String(ipo.closeDate).slice(0, 10);
    if (today >= openDay && today <= closeDay) {
      if (nowMs != null && biddingEnded(closeDay, nowMs, ipo.upiCutoffTime)) {
        return { status: 'closed', label: 'Closed' };
      }
      const daysToClose = dayNumber(closeDay) - dayNumber(today);
      if (daysToClose <= 1) return { status: 'closingSoon', label: 'Closing soon' };
      return { status: 'open', label: 'Open' };
    }
  }

  if (ipo.status === 'LISTED') return { status: 'listed', label: 'Listed' };
  if (ipo.status === 'UPCOMING') return { status: 'upcoming', label: 'Upcoming' };
  if (ipo.status === 'OPEN') return { status: 'open', label: 'Open' };
  return { status: 'closed', label: 'Closed' };
}

// Every status carries a tonal chip so the column reads at a glance (R17 #7):
// Open = live green, Closing soon = amber, Upcoming = accent blue,
// Listed = completed/positive emerald, Closed = neutral gray.
const TONE: Record<DisplayStatus, { chip: string; dot: string }> = {
  open: { chip: 'bg-green-50 text-green-700', dot: 'bg-green-600' },
  closingSoon: { chip: 'bg-amber-50 text-amber-700', dot: 'bg-amber-500' },
  upcoming: { chip: 'bg-primary/10 text-primary', dot: 'bg-primary' },
  closed: { chip: 'bg-gray-100 text-gray-600', dot: 'bg-gray-400' },
  listed: { chip: 'bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
  // Terminal states read as a warning, not as neutral "closed" — the reader must
  // not mistake a dead issue for a completed one.
  withdrawn: { chip: 'bg-red-50 text-red-700', dot: 'bg-red-500' },
  postponed: { chip: 'bg-amber-50 text-amber-800', dot: 'bg-amber-600' },
  delisted: { chip: 'bg-red-50 text-red-700', dot: 'bg-red-500' },
  unconfirmed: { chip: 'bg-amber-50 text-amber-800', dot: 'bg-amber-600' },
};

/** Just the colored status dot — used inside the pinned Company cell on mobile so
 * the standalone Status column can be dropped and a VALUE column leads (R27 #1).
 *
 * `decorative` MUST be true whenever this is rendered inside an already-labeled
 * interactive element (e.g. the company `<Link>`) — otherwise the dot's own
 * `aria-label` is prepended to that element's accessible name (#107: a screen
 * reader announced "Open Currently Open IPO" instead of "Currently Open IPO").
 * When decorative, the dot carries no accessible name of its own and is hidden
 * from the accessibility tree; the visual `title` tooltip is unaffected. */
export function StatusDot({
  ipo,
  className = '',
  decorative = false,
}: {
  ipo: StatusInput;
  className?: string;
  decorative?: boolean;
}) {
  const { status, label } = getDisplayStatus(ipo, useCutoffNow());
  return (
    <span
      className={`h-2 w-2 shrink-0 rounded-full ${TONE[status].dot} ${className}`}
      title={label}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative ? true : undefined}
    />
  );
}

/** Screen-reader-only status label for the mobile pinned Company cell.
 *
 * Round-1 review finding on #107: making the in-Link `StatusDot` decorative
 * (aria-hidden, no aria-label) fixed the link's accessible name but left
 * mobile screen-reader users with NO status announcement at all — the
 * standalone `IpoStatusChip` Status column is `hidden md:table-cell`
 * (display:none below md), which removes it from the accessibility tree on
 * mobile too, not just visually.
 *
 * Renders OUTSIDE the `<Link>` (a sibling in the same cell) so it never
 * touches the link's accessible name, and is `md:hidden` so it drops out of
 * the accessibility tree at the same breakpoint the visible `IpoStatusChip`
 * column appears — a screen-reader user hears the status exactly once,
 * from whichever of the two is actually present at the current viewport. */
export function StatusSrLabel({ ipo }: { ipo: StatusInput }) {
  const { label } = getDisplayStatus(ipo, useCutoffNow());
  return <span className="sr-only md:hidden">{label}</span>;
}

export function IpoStatusChip({ ipo }: { ipo: StatusInput }) {
  const { status, label } = getDisplayStatus(ipo, useCutoffNow());
  const tone = TONE[status];
  // On mobile the label text is hidden (dot only) so the value column has room to
  // render its FULL number, not a clipped "+30" (R23 #2). Full chip returns at sm+.
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-1.5 py-0.5 text-xs font-medium sm:px-2 ${tone.chip}`}
      title={label}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} aria-hidden />
      <span className="hidden sm:inline">{label}</span>
    </span>
  );
}
