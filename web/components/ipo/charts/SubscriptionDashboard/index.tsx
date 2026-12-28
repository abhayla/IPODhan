'use client';

/**
 * SubscriptionDashboard Component
 *
 * Comprehensive subscription tracking dashboard combining multiple visualizations:
 * - Overall subscription timeline (stacked area chart)
 * - Category breakdown (QIB, NII, Retail)
 * - Subscription heatmap (day-by-day intensity)
 * - Investor category cards (with sparklines)
 *
 * @example
 * ```tsx
 * <SubscriptionDashboard
 *   subscriptions={subscriptionData}
 *   latestSubscription={latest}
 *   companyName="XYZ Corporation"
 *   closeDate={new Date('2025-11-15')}
 * />
 * ```
 */

import { useState } from 'react';
import { OverallSubscriptionChart } from './OverallSubscriptionChart';
import { CategoryBreakdownChart } from './CategoryBreakdownChart';
import { SubscriptionHeatmap } from './SubscriptionHeatmap';
import { InvestorCategoryCards } from './InvestorCategoryCards';
import { SubscriptionCategoryTable, hasQib } from './SubscriptionCategoryTable';
import {
  transformToTimeSeriesData,
  calculateSubscriptionStats,
  getCategoryBreakdown,
  transformToHeatmapData,
  hasMinimumSubscriptionData,
  calculateSubscriptionCompleteness,
} from './utils';
import type { SubscriptionDashboardProps } from './types';
import { ChartContainer } from '../ChartContainer';
import { cn } from '@/lib/utils';
import { formatInIst } from '@/lib/utils/date-formatter';
import { isReadingAfterClose } from '@/lib/utils/subscription-final';
import { ipoEmptyStateMessage } from '@/lib/utils/ipo-empty-state-copy';
import {
  ChevronDown,
  ChevronUp,
  BarChart,
  Calendar,
  Users,
} from 'lucide-react';

export function SubscriptionDashboard({
  subscriptions,
  latestSubscription,
  companyName,
  closeDate,
  status,
  className,
  showAdvanced = false,
  defaultExpanded = false,
  bothExchanges = false,
  isSme = false,
  individualLabel = 'Retail',
  finality = { state: 'unconfirmed' },
  priceBand = null,
  chittorgarhCategories = [],
  fixedPrice = false,
}: SubscriptionDashboardProps) {
  const [isExpanded, setIsExpanded] = useState(defaultExpanded);
  const [activeView, setActiveView] = useState<
    'overview' | 'categories' | 'heatmap' | 'all'
  >('overview'); // compact default — 'all' stacked 4x subscription views (2026-07-02 review)

  // Check if we have minimum data
  const hasData = hasMinimumSubscriptionData(subscriptions);

  // No data → render nothing. A full-height "No Subscription Data" card is the
  // exact empty-state noise the R17 review flagged; the detail page's one-line
  // "Awaiting data" strip acknowledges it once instead (R17 #1).
  if (!hasData) {
    return null;
  }

  // Transform data for visualizations
  const timeSeriesData = transformToTimeSeriesData(subscriptions);
  const stats = calculateSubscriptionStats(subscriptions, latestSubscription);
  const categories = getCategoryBreakdown(latestSubscription, stats).map((c) =>
    c.category === 'Retail' ? { ...c, label: individualLabel } : c
  );
  const otherLabel = fixedPrice && !subscriptions.some(hasQib) ? 'Other investors' : 'NII';
  for (const c of categories) if (c.category === 'NII') c.label = otherLabel;
  // A fixed-price table has no bNII or sNII row, so the note must not name one.
  const notFromExchange = chittorgarhCategories
    .filter((name) => !(fixedPrice && (name === 'bNII' || name === 'sNII')))
    .map((name) => (name === 'NII' ? otherLabel : name === 'Retail' ? individualLabel : name));
  // Filled times with no shares offered: they are on a smaller offered count than the exchange's total.
  const otherBase = notFromExchange.length > 0 && subscriptions.some((s) =>
    (s.qibSubscription != null && s.qibSharesOffered == null) || (s.retailSubscription != null && s.retailSharesOffered == null));
  const heatmapData = transformToHeatmapData(subscriptions);

  // Calculate data completeness
  const completeness = calculateSubscriptionCompleteness(subscriptions);

  // Determine loading state
  const isLoading = false; // Could be passed as prop in future

  // P3-15 (T-302): the dashboard kept "real-time" framing even after the IPO
  // had CLOSED/LISTED — honest only while bidding is genuinely ongoing.
  const isStillBidding = status !== 'CLOSED' && status !== 'LISTED';
  const readingAt = latestSubscription?.timestamp;
  const afterClose = !isStillBidding && isReadingAfterClose(readingAt, closeDate);
  // "Final" needs a record: two agreeing after-close readings, or Chittorgarh's final table.
  const fromChittorgarh = finality.state === 'chittorgarh';
  const agreedOnSameShares = finality.state === 'confirmed' && 'agreedWithChittorgarh' in finality && finality.agreedWithChittorgarh === 'SAME';
  const isFinal = afterClose && finality.state !== 'unconfirmed';
  const readingDate = readingAt ? `${formatInIst(new Date(readingAt), 'dd MMM yyyy, h:mm a')} IST` : 'date not recorded';
  const readingTime = readingAt ? `${formatInIst(new Date(readingAt), 'dd MMM, h:mm a')} IST` : 'an earlier time';

  // NSE and BSE count a rupee-sized mainboard issue's shares at the band floor; others use the final price.
  const countedAtBandFloor =
    !isSme && !agreedOnSameShares && !!priceBand && priceBand.min < priceBand.max &&
    (latestSubscription as { scope?: string | null } | null)?.scope === 'CONSOLIDATED';

  // View toggles
  const viewOptions = [
    { value: 'all' as const, label: 'All Views', icon: BarChart },
    { value: 'overview' as const, label: 'Overview', icon: BarChart },
    { value: 'categories' as const, label: 'Categories', icon: Users },
    { value: 'heatmap' as const, label: 'Heatmap', icon: Calendar },
  ];

  const shouldShowView = (view: 'overview' | 'categories' | 'heatmap'): boolean => {
    return activeView === 'all' || activeView === view;
  };

  return (
    <div className={cn('rounded-lg border bg-card', className)}>
      {/* Header */}
      <div className="p-4 border-b">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div>
              <h3 className="ds-card-title !mb-1.5">Subscription by category</h3>
              {stats.total > 0 && (
                <p className="text-[34px] font-bold leading-none">{stats.total.toFixed(2)}x</p>
              )}
              {stats.total > 0 && (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {fromChittorgarh
                    ? isSme
                      ? "Not from the exchange: the total leaves out the market maker's reserved shares."
                      : 'These totals are not from the exchange.'
                    : isSme && agreedOnSameShares
                      ? "Agrees with a second published final total, which leaves out the market maker's reserved shares."
                      : isSme
                      ? "As the exchange counts it: the total includes the market maker's reserved shares. Sites that leave them out can show a higher number."
                      : countedAtBandFloor
                      ? 'This is the NSE and BSE figure. They count the shares on offer at the lowest price of the band. Sites that use the final price can show a higher number.'
                      : 'Total and shares offered as the exchange counts them.'}
                </p>
              )}
              <p className="mt-1.5 text-xs text-muted-foreground">
                {isStillBidding
                  ? 'Real-time tracking'
                  : isFinal
                    ? 'Final subscription data'
                    : afterClose && status === 'LISTED'
                      ? `Last reading, ${readingDate},`
                    : afterClose
                      ? `Reading of ${readingTime}, not yet confirmed as final,`
                      : `Reading of ${readingTime}, before bidding closed,`}{' '}
                for {companyName}
              </p>
              {fromChittorgarh && finality.state === 'chittorgarh' && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Final figures{finality.asOn ? ` as on ${formatInIst(new Date(finality.asOn), 'dd MMM yyyy, h:mm a')} IST` : ''}.
                </p>
              )}
            </div>
          </div>

          {/* Only the trend chart collapses; the figures above always show */}
          <button
            onClick={() => setIsExpanded(!isExpanded)}
            className="flex min-h-11 items-center gap-2 rounded-md px-3 text-sm font-semibold hover:bg-muted transition-colors"
            aria-expanded={isExpanded}
            aria-label={isExpanded ? 'Hide trend' : 'Show trend'}
          >
            <span>{isExpanded ? 'Hide trend' : 'Show trend'}</span>
            {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </div>

        <SubscriptionCategoryTable snapshots={subscriptions} bothExchanges={bothExchanges} isSme={isSme} individualLabel={individualLabel} fixedPrice={fixedPrice} />

        {notFromExchange.length > 0 && (
          <p className="mt-2 text-xs text-muted-foreground">
            {notFromExchange.length === 1
              ? `The ${notFromExchange[0]} figure is not from the exchange.`
              : `${notFromExchange.slice(0, -1).join(', ')} and ${notFromExchange.at(-1)} figures are not from the exchange.`}
            {otherBase && ' They use a smaller number of shares on offer than the total does, so they do not combine into the total.'}
          </p>
        )}

        {/* Unlabeled "90% data" meter removed — an opaque meter erodes trust
            on a finance page (round-8 scorer; spec deletion list). */}
      </div>

      {/* Content */}
      {isExpanded && (
        <div className="p-4">
          {/* View Selector (only shown in advanced mode) */}
          {showAdvanced && (
            <div className="flex flex-wrap gap-2 mb-6 p-4 bg-muted/30 rounded-lg">
              {viewOptions.map((option) => {
                const Icon = option.icon;
                const isActive = activeView === option.value;

                return (
                  <button
                    key={option.value}
                    onClick={() => setActiveView(option.value)}
                    className={cn(
                      'flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all',
                      isActive
                        ? 'bg-primary text-primary-foreground shadow-sm'
                        : 'bg-background hover:bg-muted'
                    )}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="space-y-6">
            {/* Overview: Overall Subscription Chart */}
            {shouldShowView('overview') && (
              <ChartContainer
                title="Overall Subscription Trend"
                description="Time-series view of subscription buildup"
                isEmpty={timeSeriesData.length === 0}
                isLoading={isLoading}
              >
                <OverallSubscriptionChart
                  individualLabel={individualLabel}
                  otherLabel={otherLabel}
                  data={timeSeriesData}
                  stats={stats}
                  closeDate={closeDate}
                  status={status}
                  isFinal={isFinal}
                  afterClose={afterClose}
                />
              </ChartContainer>
            )}

            {/* Categories: Category Breakdown + Investor Cards */}
            {shouldShowView('categories') && (
              <>
                <ChartContainer
                  title="Category Breakdown"
                  description="Subscription by investor category"
                  isEmpty={categories.length === 0}
                  isLoading={isLoading}
                >
                  <CategoryBreakdownChart categories={categories} stats={stats} />
                </ChartContainer>

                <ChartContainer
                  title="Investor Category Details"
                  description="Category-wise subscription trends"
                  isEmpty={categories.length === 0}
                  isLoading={isLoading}
                >
                  <InvestorCategoryCards
                    categories={categories}
                    subscriptions={subscriptions}
                  />
                </ChartContainer>
              </>
            )}

            {/* Heatmap: Day-by-day Activity */}
            {shouldShowView('heatmap') && heatmapData.length > 0 && (
              <ChartContainer
                title="Daily Activity Heatmap"
                description="Subscription intensity day-by-day"
                isEmpty={heatmapData.length === 0}
                isLoading={isLoading}
              >
                <SubscriptionHeatmap data={heatmapData} />
              </ChartContainer>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// Re-export types for convenience
export type { SubscriptionDashboardProps } from './types';
