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
  const categories = getCategoryBreakdown(latestSubscription, stats);
  const heatmapData = transformToHeatmapData(subscriptions);

  // Calculate data completeness
  const completeness = calculateSubscriptionCompleteness(subscriptions);

  // Determine loading state
  const isLoading = false; // Could be passed as prop in future

  // P3-15 (T-302): the dashboard kept "real-time" framing even after the IPO
  // had CLOSED/LISTED — honest only while bidding is genuinely ongoing.
  const isStillBidding = status !== 'CLOSED' && status !== 'LISTED';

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

  // Bars share one scale, the largest category, so a 20x and a 5x category stay distinguishable.
  const barMax = Math.max(1, stats.qib ?? 0, stats.nii ?? 0, stats.retail ?? 0);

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
              <p className="mt-1.5 text-xs text-muted-foreground">
                {isStillBidding ? 'Real-time tracking' : 'Final subscription data'} for {companyName}
              </p>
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

        {[
          ['QIB', stats.qib],
          ['NII', stats.nii],
          ['Retail', stats.retail],
        ].some(([, v]) => v != null && Number(v) > 0) && (
          <div className="mt-3" aria-label="Subscription by category">
            {(
              [
                ['QIB', stats.qib],
                ['NII', stats.nii],
                ['Retail', stats.retail],
              ] as [string, number | null][]
            )
              .filter(([, v]) => v != null && v > 0)
              .map(([label, v]) => (
                <div key={label} className="my-2 grid grid-cols-[64px_1fr_64px] items-center gap-2.5 text-[13px]">
                  <span>{label}</span>
                  <div className="relative h-3 overflow-hidden rounded-md bg-muted">
                    <i
                      className="absolute inset-y-0 left-0 rounded-md bg-primary"
                      style={{ width: `${Math.max(0.75, ((v as number) / barMax) * 100)}%` }}
                    />
                  </div>
                  <b className="text-right">{(v as number).toFixed(2)}x</b>
                </div>
              ))}
          </div>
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
                  data={timeSeriesData}
                  stats={stats}
                  closeDate={closeDate}
                  status={status}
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
