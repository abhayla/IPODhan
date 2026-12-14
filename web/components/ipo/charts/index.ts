/**
 * Chart Components - Barrel Export
 *
 * Centralized exports for all chart components and utilities.
 * Import any chart component from this file for convenience.
 *
 * @example
 * ```ts
 * import { LineChartBase, ChartContainer, transformFinancialData } from '@/components/ipo/charts';
 * ```
 */

// Base Chart Components
export type { LineChartBaseProps, LineConfig } from './base/LineChartBase';
export { LineChartBase } from './base/lazy-charts';
export type { AreaChartBaseProps, AreaConfig } from './base/AreaChartBase';
export { AreaChartBase } from './base/lazy-charts';
export type { BarChartBaseProps, BarConfig } from './base/BarChartBase';
export { BarChartBase } from './base/lazy-charts';
export type { PieChartBaseProps, PieDataItem } from './base/PieChartBase';
export { PieChartBase } from './base/lazy-charts';
export type {
  ComposedChartBaseProps,
  ChartSeriesConfig,
  YAxisConfig,
} from './base/ComposedChartBase';
export { ComposedChartBase } from './base/lazy-charts';
export { TimelineBase, type TimelineBaseProps, type TimelineMilestone } from './base/TimelineBase';
export type { GaugeChartBaseProps, GaugeColorRange } from './base/GaugeChartBase';
export { GaugeChartBase } from './base/lazy-charts';

// Chart Container & UI Components
export {
  ChartContainer,
  ChartSkeleton,
  ChartEmptyState,
  ChartErrorState,
  type ChartContainerProps,
} from './ChartContainer';

// Data Transformation Utilities (re-export from lib/utils)
export {
  transformFinancialData,
  transformSubscriptionData,
  calculateGrowth,
  calculateTrends,
  formatCurrency,
  formatPercentage,
  formatNumber,
  formatDate,
  getColorByValue,
  getLatestValue,
  calculateAverage,
  groupBy,
  type FinancialDataRaw,
  type SubscriptionDataRaw,
  type FinancialChartData,
  type SubscriptionChartData,
} from '@/lib/utils/chart-data';

// Financial Performance Charts (Phase 3)
export { default as FinancialPerformanceCharts } from './FinancialPerformanceCharts';
export type {
  FinancialPerformanceChartsProps,
  FinancialDataFromDB,
  FinancialChartDataWithMargins,
  IndustryBenchmarks,
  PeerData,
  FinancialRatioItem,
} from './FinancialPerformanceCharts/types';

// Subscription Dashboard (Phase 3)
export { SubscriptionDashboard } from './SubscriptionDashboard';
export type {
  SubscriptionDashboardProps,
  CategorySubscription,
  SubscriptionTimePoint,
  SubscriptionStats,
  SubscriptionHeatmapPoint,
} from './SubscriptionDashboard/types';

// Demand Graph (Phase 3)
export { DemandGraph } from './DemandGraph';
export type {
  DemandGraphProps,
  IPODemandRecord,
  DemandChartData,
  DemandSummary,
} from './DemandGraph/types';
