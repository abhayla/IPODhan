'use client';

import { cn } from '@/lib/utils';
import { DATE_AWAITED, dateCanStillArrive } from '@/lib/utils/date-awaited';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { formatInIst } from '@/lib/utils/date-formatter';
import type { TimelineMilestone } from '@/components/ipo/charts';
import type { IPO } from '@/lib/db/types';
import { useCutoffNow } from '@/components/listing/ipo-status';
import { getCurrentMilestone } from '@/components/ipo/timeline-milestone';

interface IPOTimelineWidgetProps {
  /** IPO data containing dates */
  ipo: Pick<IPO, 'openDate' | 'closeDate' | 'allotmentDate' | 'listingDate' | 'status'>;
  /** Additional IPO details with intermediate dates */
  ipoDetails?: {
    basisOfAllotmentDate: Date | string | null;
    initiationOfRefundsDate: Date | string | null;
    creditOfSharesDate: Date | string | null;
  } | null;
  /** Anchor bidding date (`anchor_investors.bid_date`) - one day before open. */
  anchorBidDate?: Date | string | null;
  /** Date the RHP was filed with the exchange (`documents.filing_date`). */
  rhpFilingDate?: Date | string | null;
  /** False when the page shows no offer document, so the footnote does not send the reader to one. */
  hasOfferDocument?: boolean;
  /** UPI mandate cut-off, e.g. "5:00 PM on the last day" (`ipo_details`). */
  upiCutoffTime?: string | null;
  /** The SEBI cut-off, passed only when no value is stored; shown in the fact row, not used for timing. */
  computedUpiCutoffTime?: string | null;
  /**
   * Per-investor-class bid submission windows as the price band advertisement
   * prints them (`ipo_details.bid_windows`). Null/empty renders nothing - most
   * IPOs in the table have no advertisement parsed yet.
   */
  /** Not shown: the stored text is raw document extraction and can be garbled; the approved mockup has no such table. */
  bidWindows?: { activity: string; window: string }[] | null;
  /** What a date still to come says (OD-312). */
  awaitedLabel?: string;
  /** Custom class name */
  className?: string;
}

/**
 * IPOTimelineWidget - Visual timeline of IPO lifecycle stages
 *
 * Shows 8 key milestones in the IPO process:
 * 1. Announced - When IPO was announced
 * 2. Bidding Open - Open date
 * 3. Bidding Close - Close date
 * 4. Basis of Allotment - When allotment is finalized
 * 5. Allotment - Allotment date
 * 6. Initiation of Refunds - When refunds are processed
 * 7. Credit of Shares - When shares are credited to Demat
 * 8. Listing - Listing date
 *
 * Automatically determines milestone status based on IPO status and dates.
 *
 * @example
 * ```tsx
 * <IPOTimelineWidget ipo={ipoData} ipoDetails={detailsData} />
 * ```
 */
export function IPOTimelineWidget({
  ipo,
  ipoDetails,
  anchorBidDate = null,
  rhpFilingDate = null,
  hasOfferDocument = true,
  upiCutoffTime = null,
  computedUpiCutoffTime = null,
  awaitedLabel = DATE_AWAITED,
  className,
}: IPOTimelineWidgetProps) {
  // Dates that sit outside the eight-milestone track but still belong to the
  // bidding calendar. Rendered as a plain fact row under the timeline so the
  // milestone indices above stay untouched. Absent values render nothing.
  const formatDate = (d: Date | string | null): string | null => {
    if (!d) return null;
    const parsed = new Date(d);
    return Number.isNaN(parsed.getTime())
      ? null
      : parsed.toLocaleDateString('en-IN', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          timeZone: 'Asia/Kolkata',
        });
  };

  const extraDates: Array<{ label: string; value: string }> = [
    { label: 'Anchor bidding', value: formatDate(anchorBidDate) ?? '' },
    { label: 'RHP filed', value: formatDate(rhpFilingDate) ?? '' },
    { label: 'UPI mandate cut-off', value: upiCutoffTime || computedUpiCutoffTime || '' },
  ].filter((d) => d.value !== '');
  // First render uses the IST day only; after hydration the bidding cut-off applies (OD-220).
  const cutoffNow = useCutoffNow();
  const currentMilestone = getCurrentMilestone(
    {
      status: ipo.status,
      openDate: ipo.openDate,
      closeDate: ipo.closeDate,
      allotmentDate: ipo.allotmentDate,
      listingDate: ipo.listingDate,
      basisOfAllotmentDate: ipoDetails?.basisOfAllotmentDate,
      initiationOfRefundsDate: ipoDetails?.initiationOfRefundsDate,
      creditOfSharesDate: ipoDetails?.creditOfSharesDate,
      upiCutoffTime,
    },
    cutoffNow
  );
  // React 18 keeps server attributes when hydration finds a difference, so the track remounts when the clock arrives.
  const trackKey = cutoffNow === null ? 'server' : 'clock';

  // Build timeline milestones
  const milestones: TimelineMilestone[] = [
    {
      id: 'announced',
      label: 'Announced',
      description: 'IPO announced',
      date: null, // Usually we don't have announcement date
      status: currentMilestone >= 1 ? 'completed' : 'upcoming',
    },
    {
      id: 'open',
      label: 'Bidding Open',
      description: 'Subscription starts',
      date: ipo.openDate ? new Date(ipo.openDate) : null,
      status: currentMilestone >= 2 ? (currentMilestone === 2 ? 'current' : 'completed') : 'upcoming',
    },
    {
      id: 'close',
      label: 'Bidding Close',
      description: 'Subscription ends',
      date: ipo.closeDate ? new Date(ipo.closeDate) : null,
      status: currentMilestone >= 3 ? (currentMilestone === 3 ? 'current' : 'completed') : 'upcoming',
    },
    {
      id: 'basis-allotment',
      label: 'Basis of Allotment',
      description: 'Allotment finalized',
      date: ipoDetails?.basisOfAllotmentDate ? new Date(ipoDetails.basisOfAllotmentDate) : null,
      status: currentMilestone >= 4 ? (currentMilestone === 4 ? 'current' : 'completed') : 'upcoming',
    },
    {
      id: 'allotment',
      label: 'Allotment',
      description: 'Shares allotted',
      date: ipo.allotmentDate
        ? new Date(ipo.allotmentDate)
        : ipoDetails?.basisOfAllotmentDate
          ? new Date(ipoDetails.basisOfAllotmentDate)
          : null,
      status: currentMilestone >= 5 ? (currentMilestone === 5 ? 'current' : 'completed') : 'upcoming',
    },
    {
      id: 'refunds',
      label: 'Initiation of Refunds',
      description: 'Refunds processed',
      date: ipoDetails?.initiationOfRefundsDate ? new Date(ipoDetails.initiationOfRefundsDate) : null,
      status: currentMilestone >= 6 ? (currentMilestone === 6 ? 'current' : 'completed') : 'upcoming',
    },
    {
      id: 'credit-shares',
      label: 'Credit of Shares',
      description: 'Shares credited',
      date: ipoDetails?.creditOfSharesDate ? new Date(ipoDetails.creditOfSharesDate) : null,
      status: currentMilestone >= 7 ? (currentMilestone === 7 ? 'current' : 'completed') : 'upcoming',
    },
    {
      id: 'listing',
      label: 'Listing',
      description: 'Trading begins',
      date: ipo.listingDate ? new Date(ipo.listingDate) : null,
      status: currentMilestone >= 8 ? 'completed' : (currentMilestone === 7 ? 'upcoming' : 'upcoming'),
    },
  ];

  const datesCanArrive = dateCanStillArrive(ipo.status);
  for (const m of milestones) {
    if (datesCanArrive && m.id !== 'announced' && m.status !== 'completed') m.dateAwaited = true;
  }

  // The approved mockup shows six steps; the announcement has no date and the basis of allotment is the allotment day.
  const shown = milestones.filter((m) => !['announced', 'basis-allotment'].includes(m.id));
  const stepName: Record<string, string> = {
    open: 'Opens',
    close: 'Closes',
    allotment: 'Allotment',
    refunds: 'Refunds',
    'credit-shares': 'Shares credited',
    listing: 'Listing',
  };
  const dayLabel = (m: TimelineMilestone): string | null => {
    if (!m.date) return null;
    const label = formatInIst(m.date, 'EEE d MMM');
    return m.id === 'close' && upiCutoffTime ? `${label}, ${upiCutoffTime}` : label;
  };
  const closeLabel = ipo.closeDate ? formatInIst(new Date(ipo.closeDate), 'EEE d MMM yyyy') : null;
  const openLabel = ipo.openDate ? formatInIst(new Date(ipo.openDate), 'EEE d MMM yyyy') : null;
  // Stored status stays OPEN until the IST day ends (OD-220), so the line follows the same step the track shows.
  const summary =
    currentMilestone === 1 && openLabel
      ? `Bidding opens on ${openLabel}.`
      : currentMilestone === 2 && closeLabel
        ? `Bidding is open. Closes on ${closeLabel}.`
        : currentMilestone === 3
          ? 'Bidding is closed. Allotment is next.'
          : null;

  // "Today" row (mockup v2): only on the client clock, and only when today's IST day lies strictly between two
  // consecutive steps that both have a date. A neighbour whose date is awaited never gets one.
  const dayOf = (m: TimelineMilestone): string | null => (m.date ? formatInIst(m.date, 'yyyy-MM-dd') : null);
  const todayIso = cutoffNow === null ? null : istDayIso(new Date(cutoffNow));
  let todayAfter = -1;
  if (todayIso) {
    for (let i = 0; i < shown.length - 1; i++) {
      const a = dayOf(shown[i]);
      const b = dayOf(shown[i + 1]);
      if (a && b && a < todayIso && todayIso < b) {
        todayAfter = i;
        break;
      }
    }
  }
  const todayNote: Record<string, string> = { open: 'Bidding open', close: 'Bidding closed' };

  return (
    <section className={cn('ds-card @container', className)} aria-labelledby="timetable-heading">
      <h2 id="timetable-heading" className="ds-card-title">IPO timetable</h2>
      {summary && <p className="-mt-1 mb-2.5 text-xs text-muted-foreground">{summary}</p>}
      <ol className="ds-steps" key={trackKey}>
        {shown.flatMap((m, i) => {
          const label = dayLabel(m);
          const status = i === todayAfter && m.status === 'current' ? 'completed' : m.status;
          const rows = [
            <li key={m.id} data-status={status} data-step={m.id} className={`ds-step ds-step-${status}`}>
              <b>{stepName[m.id] ?? m.label}</b>
              {label ? (
                <span>{label}</span>
              ) : m.dateAwaited ? (
                <span className="italic">{awaitedLabel}</span>
              ) : null}
            </li>,
          ];
          if (i === todayAfter && todayIso) {
            rows.push(
              <li key="today" data-status="current" data-step="today" className="ds-step ds-step-current">
                <b>
                  Today
                  <span className="ds-today">{formatInIst(new Date(cutoffNow as number), 'd MMM')}</span>
                </b>
                <span>{todayNote[m.id] ?? 'Waiting for the next step'}</span>
              </li>
            );
          }
          return rows;
        })}
      </ol>

      {extraDates.length > 0 && (
        <dl className="mt-3 grid grid-cols-1 gap-2 border-t border-border pt-3 @[600px]:grid-cols-3">
          {extraDates.map((d) => (
            <div key={d.label}>
              <dt className="text-[11px] text-muted-foreground">{d.label}</dt>
              <dd className="text-[13px] font-semibold">{d.value}</dd>
            </div>
          ))}
        </dl>
      )}

      <p className="mt-2 text-[11px] leading-[1.4] text-muted-foreground">
        All dates are tentative and subject to market conditions and regulatory approvals
        {hasOfferDocument ? '; refer to the DRHP/RHP for detailed terms.' : '.'}
      </p>
    </section>
  );
}
