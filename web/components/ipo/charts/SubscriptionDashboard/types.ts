/**
 * SubscriptionDashboard Types
 *
 * Type definitions for subscription tracking visualization components
 */
import type { PageSubscriptionFinality } from '@/lib/ipo-detail/page-subscription-finality';

import type { SubscriptionDataRaw } from '@/lib/utils/chart-data';

/**
 * Subscription category breakdown
 */
export interface CategorySubscription {
  category: 'QIB' | 'NII' | 'Retail' | 'Employee' | 'Shareholder';
  subscription: number;
  applications: number | null;
  sharesOffered: number | null;
  label: string;
  color: string;
}

/**
 * Time-series subscription data point
 */
export interface SubscriptionTimePoint {
  date: Date;
  dateLabel: string;
  totalSubscription: number;
  qibSubscription: number | null;
  niiSubscription: number | null;
  retailSubscription: number | null;
  employeeSubscription: number | null;
  shareholderSubscription: number | null;
}

/**
 * Subscription statistics
 */
export interface SubscriptionStats {
  total: number;
  qib: number | null;
  nii: number | null;
  retail: number | null;
  employee: number | null;
  shareholder: number | null;
  totalApplications: number | null;
  peakSubscription: number;
  peakDate: Date | null;
  averageDaily: number;
}

/**
 * Subscription heatmap data point
 */
export interface SubscriptionHeatmapPoint {
  date: Date;
  dateLabel: string;
  intensity: number; // 0-100 (normalized subscription)
  subscription: number;
  dayOfBidding: number; // Day 1, 2, 3...
}

/**
 * Props for SubscriptionDashboard
 */
export interface SubscriptionDashboardProps {
  /** Whether the latest snapshot is recorded as final, and by whom; absent means not confirmed. */
  finality?: PageSubscriptionFinality;
  /** Categories of the latest snapshot that no exchange gave (OD-319), as the table names them. */
  publicCategories?: string[];
  /** A fixed-price offer: individual and other investors, no QIB/sNII/bNII parts. */
  fixedPrice?: boolean;
  /** The issue's price band; two different prices mean the exchange's shares on offer are counted at the lower one. */
  priceBand?: { min: number; max: number } | null;
  /** Historical subscription data */
  subscriptions: SubscriptionDataRaw[];
  /** Latest subscription value */
  latestSubscription: SubscriptionDataRaw | null;
  /** Company name for title */
  companyName: string;
  /** IPO close date for context */
  closeDate: Date | null;
  /** IPO lifecycle status (UPCOMING/OPEN/CLOSED/LISTED) — drives status-aware empty-state copy */
  status?: string;
  /** Custom className */
  className?: string;
  /** Show advanced view (default: false) */
  showAdvanced?: boolean;
  /** Default expanded state (default: true) */
  defaultExpanded?: boolean;
  /** The issue lists on both NSE and BSE, so a one-exchange reading is labelled. */
  bothExchanges?: boolean;
  /** SME issue: the exchange's total includes the market maker's reserved shares. */
  isSme?: boolean;
  /** What the individual category is called (SME two-lot issues: "Individual"). */
  individualLabel?: string;
}

/**
 * Props for OverallSubscriptionChart
 */
export interface OverallSubscriptionChartProps {
  data: SubscriptionTimePoint[];
  stats: SubscriptionStats;
  closeDate: Date | null;
  /** IPO lifecycle status — drives past- vs present-tense caption wording (P3-15) */
  status?: string;
  /** True only when the latest reading was taken after bidding closed; "Final" is said for nothing else. */
  isFinal?: boolean;
  /** The latest reading is from after the close; without isFinal it is unconfirmed, not early. */
  afterClose?: boolean;
  className?: string;
  /** What the individual category is called (SME two-lot issues: "Individual"). */
  individualLabel?: string;
  otherLabel?: string;
}

/**
 * Props for CategoryBreakdownChart
 */
export interface CategoryBreakdownChartProps {
  categories: CategorySubscription[];
  stats: SubscriptionStats;
  className?: string;
}

/**
 * Props for SubscriptionHeatmap
 */
export interface SubscriptionHeatmapProps {
  data: SubscriptionHeatmapPoint[];
  className?: string;
}

/**
 * Props for InvestorCategoryCards
 */
export interface InvestorCategoryCardsProps {
  categories: CategorySubscription[];
  subscriptions: SubscriptionDataRaw[];
  className?: string;
}
