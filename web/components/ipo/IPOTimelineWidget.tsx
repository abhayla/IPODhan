'use client';

import { TimelineBase, TimelineMilestone } from '@/components/ipo/charts';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Megaphone,
  Calendar,
  CheckCircle,
  Users,
  Banknote,
  FileCheck,
  DollarSign,
  Download
} from 'lucide-react';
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
  /** UPI mandate cut-off, e.g. "5:00 PM on the last day" (`ipo_details`). */
  upiCutoffTime?: string | null;
  /**
   * Per-investor-class bid submission windows as the price band advertisement
   * prints them (`ipo_details.bid_windows`). Null/empty renders nothing - most
   * IPOs in the table have no advertisement parsed yet.
   */
  bidWindows?: { activity: string; window: string }[] | null;
  /** Show in compact mode (smaller, horizontal only) */
  compact?: boolean;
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
  bidWindows,
  anchorBidDate = null,
  rhpFilingDate = null,
  upiCutoffTime = null,
  compact = false,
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
    { label: 'UPI mandate cut-off', value: upiCutoffTime ?? '' },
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
      icon: <Megaphone className="h-3 w-3" />,
    },
    {
      id: 'open',
      label: 'Bidding Open',
      description: 'Subscription starts',
      date: ipo.openDate ? new Date(ipo.openDate) : null,
      status: currentMilestone >= 2 ? (currentMilestone === 2 ? 'current' : 'completed') : 'upcoming',
      icon: <Calendar className="h-3 w-3" />,
    },
    {
      id: 'close',
      label: 'Bidding Close',
      description: 'Subscription ends',
      date: ipo.closeDate ? new Date(ipo.closeDate) : null,
      status: currentMilestone >= 3 ? (currentMilestone === 3 ? 'current' : 'completed') : 'upcoming',
      icon: <CheckCircle className="h-3 w-3" />,
    },
    {
      id: 'basis-allotment',
      label: 'Basis of Allotment',
      description: 'Allotment finalized',
      date: ipoDetails?.basisOfAllotmentDate ? new Date(ipoDetails.basisOfAllotmentDate) : null,
      status: currentMilestone >= 4 ? (currentMilestone === 4 ? 'current' : 'completed') : 'upcoming',
      icon: <FileCheck className="h-3 w-3" />,
    },
    {
      id: 'allotment',
      label: 'Allotment',
      description: 'Shares allotted',
      date: ipo.allotmentDate ? new Date(ipo.allotmentDate) : null,
      status: currentMilestone >= 5 ? (currentMilestone === 5 ? 'current' : 'completed') : 'upcoming',
      icon: <Users className="h-3 w-3" />,
    },
    {
      id: 'refunds',
      label: 'Initiation of Refunds',
      description: 'Refunds processed',
      date: ipoDetails?.initiationOfRefundsDate ? new Date(ipoDetails.initiationOfRefundsDate) : null,
      status: currentMilestone >= 6 ? (currentMilestone === 6 ? 'current' : 'completed') : 'upcoming',
      icon: <DollarSign className="h-3 w-3" />,
    },
    {
      id: 'credit-shares',
      label: 'Credit of Shares',
      description: 'Shares credited',
      date: ipoDetails?.creditOfSharesDate ? new Date(ipoDetails.creditOfSharesDate) : null,
      status: currentMilestone >= 7 ? (currentMilestone === 7 ? 'current' : 'completed') : 'upcoming',
      icon: <Download className="h-3 w-3" />,
    },
    {
      id: 'listing',
      label: 'Listing',
      description: 'Trading begins',
      date: ipo.listingDate ? new Date(ipo.listingDate) : null,
      status: currentMilestone >= 8 ? 'completed' : (currentMilestone === 7 ? 'upcoming' : 'upcoming'),
      icon: <Banknote className="h-3 w-3" />,
    },
  ];

  // "Date awaited" only where a step can still happen: never on a listed, withdrawn or delisted IPO.
  const datesCanArrive = ['UPCOMING', 'OPEN', 'CLOSED'].includes(String(ipo.status));
  for (const m of milestones) {
    if (datesCanArrive && m.id !== 'announced' && m.status !== 'completed') m.dateAwaited = true;
  }

  if (compact) {
    // Compact mode - minimal card
    return (
      <Card className={className}>
        <CardContent className="pt-6">
          <TimelineBase
            key={trackKey}
            milestones={milestones}
            orientation="horizontal"
            showConnectors
            dateFormat="dd MMM"
            showDescriptions={false}
            dotSize="small"
            spacing="1rem"
          />
        </CardContent>
      </Card>
    );
  }

  // Full mode - with header
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Calendar className="h-5 w-5 text-blue-600" />
          IPO Timeline
        </CardTitle>
        <p className="text-sm text-muted-foreground mt-1">
          Track the IPO lifecycle from announcement to listing
        </p>
      </CardHeader>
      <CardContent>
        {/* Spec D4.1: compact timeline — dots + short labels, no descriptions
            (desktop clipped the last steps; mobile showed 2 of 8) */}
        <TimelineBase
          key={trackKey}
          milestones={milestones}
          orientation="horizontal"
          showConnectors
          dateFormat="dd MMM"
          dotSize="small"
        />

        {extraDates.length > 0 && (
          <div className="mt-6 grid grid-cols-1 gap-3 border-t pt-4 sm:grid-cols-3">
            {extraDates.map((d) => (
              <div key={d.label}>
                <p className="text-xs text-muted-foreground">{d.label}</p>
                <p className="text-sm font-medium">{d.value}</p>
              </div>
            ))}
          </div>
        )}

        {bidWindows && bidWindows.length > 0 && (
          <div className="mt-6 border-t pt-4">
            <p className="text-sm font-semibold mb-3">Bid submission windows</p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th className="py-2 px-3 text-left font-semibold">Application</th>
                    <th className="py-2 px-3 text-left font-semibold">Window</th>
                  </tr>
                </thead>
                <tbody>
                  {bidWindows.map((w) => (
                    <tr key={w.activity} className="border-b last:border-0 align-top">
                      <td className="py-2 px-3">{w.activity}</td>
                      <td className="py-2 px-3 whitespace-nowrap">{w.window}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        <p className="mt-4 text-xs text-muted-foreground">
          All dates are tentative and subject to market conditions and regulatory
          approvals; refer to the DRHP/RHP for detailed terms.
        </p>
      </CardContent>
    </Card>
  );
}
