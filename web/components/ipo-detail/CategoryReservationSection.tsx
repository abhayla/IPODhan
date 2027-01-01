/**
 * Category Reservation Section
 * Story 11.15: Share Allocation by Investor Category
 *
 * Displays the category-wise reservation of shares including:
 * - QIB, NII, Retail, Employee (optional), HiAnchor (optional)
 * - Reservation percentage
 * - Shares offered
 * - Maximum allottees (for retail)
 *
 * @component
 * @param {Object} reservationData - Reservation data from ipo_details table
 */

import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Users, PieChart } from 'lucide-react';
import type { IndividualCategory } from '@ipodhan/shared/utils/retail-min-lots';

interface CategoryReservationData {
  qibSharesOffered: number | null;
  niiSharesOffered: number | null;
  retailSharesOffered: number | null;
  retailMaxAllottees: number | null;
  employeeSharesOffered: number | null;
  anchorSharesOffered: number | null;
}

interface CategoryReservationSectionProps {
  reservationData: CategoryReservationData | null;
  /**
   * Allocation percentages as stated in the price-band advertisement
   * (`ipo_details.allocation_pct`), e.g. `{ qib: 50, nii: 15, retail: 35 }`.
   * Independent of the share counts above - an issue can publish the split
   * before the per-category share counts are known.
   */
  allocationPct?: Record<string, number> | null;
  /** Exchange designated for the basis of allotment (`ipo_details`). */
  designatedExchange?: string | null;
  /** The reader recorded that the offer document prints [●] where the category share counts go. */
  countsBlankInFiling?: boolean;
  /** The offer document says this offer has no anchor investor portion. */
  noAnchorPortion?: boolean;
  /** A fixed-price offer: the book-built anchor sentence does not apply. */
  fixedPrice?: boolean;
  /** The anchor block is "not applicable" (OD-356): only then is it said that there is no anchor round. */
  anchorNotApplicable?: boolean;
  /** SME only: the portion the categories below do not include. */
  marketMakerShares?: number | null;
  /** Which application rule this issue follows (board and issue date). */
  category?: IndividualCategory;
  /** Worked out from the two NII parts; null when they are not proven. */
  niiMaxAllottees?: { small: number; big: number } | null;
  /** Say so on the NII row when no figure can be worked out. */
  niiAllotteesUnconfirmed?: boolean;
  /** The individual figure was worked out by us, not read from a source. */
  retailWorkedOut?: boolean;
}

/** Human labels for the keys the price-band ad uses. */
const ALLOCATION_LABELS: Record<string, string> = {
  qib: 'Qualified Institutional Buyers (QIB)',
  nii: 'Non-Institutional Investors (NII)',
  retail: 'Retail Individual Investors (RII)',
  employee: 'Employee Reservation',
  anchor: 'Anchor Investors',
  shareholder: 'Shareholder Reservation',
};

/** Who the individual and non-institutional rows are; an amount is stated only when the rule is known. */
const CATEGORY_WORDING: Record<IndividualCategory, { individual: string; individualNote: string; niiNote: string }> = {
  retail: {
    individual: 'Retail Individual Investors (RII)',
    individualNote: 'Individual investors with application size up to ₹2 lakhs',
    niiNote: 'HNI investors with application size above ₹2 lakhs',
  },
  sme_individual: {
    individual: 'Individual Investors',
    individualNote: 'Applications for exactly 2 lots, above ₹2 lakh',
    niiNote: 'Applications for more than 2 lots',
  },
  unknown: {
    individual: 'Individual Investors',
    individualNote: 'Individual investors',
    niiNote: 'Non-institutional investors',
  },
};

/**
 * Category definition for table display
 */
interface Category {
  name: string;
  sharesOffered: number;
  maxAllottees?: number;
  /** What the allottees cell says when it is not one number. */
  allotteesText?: string[];
  description: string;
}

/**
 * Format number with commas (Indian numbering system)
 */
function formatNumber(value: number): string {
  return value.toLocaleString('en-IN');
}

/**
 * SEBI bounds (spec 1.3 field 50): under Reg 6(1) the QIB figure is a ceiling (at most 50) and the others
 * floors; under Reg 6(2) QIB is the floor (at least 75) and the others ceilings. A set inside neither is
 * shown as stored.
 */
function allocationBound(allocationPct: Record<string, number>, key: string): string {
  const { qib, nii, retail } = allocationPct;
  const capped = qib <= 50 && nii >= 15 && retail >= 35;
  const floored = qib >= 75 && nii <= 15 && retail <= 10;
  if ((!capped && !floored) || !['qib', 'nii', 'retail'].includes(key)) return '';
  return (key === 'qib') === capped ? 'Up to ' : 'At least ';
}

/**
 * Calculate percentage of total
 */
function calculatePercentage(shares: number, total: number): string {
  if (total === 0) return '0.00%';
  return `${((shares / total) * 100).toFixed(2)}%`;
}

export function CategoryReservationSection({
  reservationData,
  allocationPct = null,
  designatedExchange = null,
  countsBlankInFiling = false,
  noAnchorPortion = false,
  fixedPrice = false,
  anchorNotApplicable = false,
  marketMakerShares = null,
  category: applicationCategory = 'retail',
  niiMaxAllottees = null,
  niiAllotteesUnconfirmed = false,
  retailWorkedOut = false,
}: CategoryReservationSectionProps) {
  const wording = CATEGORY_WORDING[applicationCategory];
  const allocationEntries = allocationPct
    ? Object.entries(allocationPct).filter(([, v]) => Number.isFinite(v))
    : [];
  // A fixed-price offer splits into individual and other investors. Where a QIB figure is printed, the
  // categories are shown as printed instead.
  const twoWaySplit =
    fixedPrice &&
    !((reservationData?.qibSharesOffered ?? 0) > 0) &&
    !allocationEntries.some(([key]) => key.toLowerCase() === 'qib');
  const otherName = twoWaySplit ? 'Other Investors' : ALLOCATION_LABELS.nii;

  // Don't render if there is nothing at all to show. W-151: `reservationData`
  // is now an object of nulls for every IPO whose filing was persisted without
  // per-category counts, so the object's PRESENCE proves nothing - only a
  // non-null count does.
  const hasCounts = Boolean(
    reservationData &&
      Object.values(reservationData).some((v) => v !== null && v !== undefined)
  );
  if (!hasCounts && allocationEntries.length === 0 && !designatedExchange) {
    return null;
  }

  // Build categories array based on available data
  const categories: Category[] = [];

  if (reservationData && reservationData.qibSharesOffered !== null && reservationData.qibSharesOffered > 0) {
    categories.push({
      name: 'Qualified Institutional Buyers (QIB)',
      sharesOffered: reservationData.qibSharesOffered,
      allotteesText: ['No fixed number'],
      description: 'Institutional investors like mutual funds, insurance companies, banks',
    });
  }

  if (reservationData && reservationData.niiSharesOffered !== null && reservationData.niiSharesOffered > 0) {
    categories.push({
      name: otherName,
      sharesOffered: reservationData.niiSharesOffered,
      allotteesText: niiMaxAllottees
        ? [`sNII ${formatNumber(niiMaxAllottees.small)}*`, `bNII ${formatNumber(niiMaxAllottees.big)}*`]
        : niiAllotteesUnconfirmed
          ? ['Not confirmed yet']
          : undefined,
      description: twoWaySplit
        ? 'Individuals applying for more than the minimum, companies, institutions and other investors'
        : wording.niiNote,
    });
  }

  if (reservationData && reservationData.retailSharesOffered !== null && reservationData.retailSharesOffered > 0) {
    categories.push({
      name: wording.individual,
      sharesOffered: reservationData.retailSharesOffered,
      maxAllottees: reservationData.retailMaxAllottees ?? undefined,
      allotteesText:
        retailWorkedOut && reservationData.retailMaxAllottees
          ? [`${formatNumber(reservationData.retailMaxAllottees)}*`]
          : undefined,
      description: wording.individualNote,
    });
  }

  if (reservationData && reservationData.employeeSharesOffered !== null && reservationData.employeeSharesOffered > 0) {
    categories.push({
      name: 'Employee Reservation',
      sharesOffered: reservationData.employeeSharesOffered,
      description: 'Reserved for company employees',
    });
  }

  if (reservationData && reservationData.anchorSharesOffered !== null && reservationData.anchorSharesOffered > 0) {
    categories.push({
      name: 'Anchor Investors',
      sharesOffered: reservationData.anchorSharesOffered,
      description: 'Strategic investors allotted shares before IPO opening',
    });
  }

  // The printed percentages are limits, not the split on offer (Dasra prints 50/15/35 and reserves 1% for
  // QIB). With all three counts the table below is the split, so the limits are not shown beside it.
  const hasCategorySplit = [
    reservationData?.qibSharesOffered,
    reservationData?.niiSharesOffered,
    reservationData?.retailSharesOffered,
  ].every((v) => typeof v === 'number');

  // Don't render if there is neither a category table nor a published split
  if (categories.length === 0 && allocationEntries.length === 0 && !designatedExchange) {
    return null;
  }

  // Calculate total shares offered
  const totalSharesOffered = categories.reduce((sum, cat) => sum + cat.sharesOffered, 0);

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <PieChart className="h-5 w-5 text-primary" />
          <CardTitle>Issue reservation</CardTitle>
        </div>
        <p className="text-sm text-muted-foreground">
          Share allocation across different investor categories
        </p>
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          {/* The limits as published in the offer document, until the per-category share counts are known. */}
          {allocationEntries.length > 0 && !hasCategorySplit && (
            <div className="overflow-x-auto">
              <p className="text-sm font-semibold mb-1">Reservation limits</p>
              <p className="text-sm text-muted-foreground mb-3">
                The limits stated for the offer, not the number of shares reserved for each category.
              </p>
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-left">Category</th>
                    <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">Limit, share of net offer</th>
                  </tr>
                </thead>
                <tbody>
                  {allocationEntries.map(([key, value]) => (
                    <tr key={key} className="border-b last:border-0">
                      <td className="px-1.5 py-[7px] font-medium">
                        {key.toLowerCase() === 'retail'
                          ? wording.individual
                          : key.toLowerCase() === 'nii'
                            ? otherName
                            : ALLOCATION_LABELS[key.toLowerCase()] ?? key.toUpperCase()}
                      </td>
                      <td className="px-1.5 py-[7px] text-right font-semibold text-primary">
                        {`${allocationBound(allocationPct ?? {}, key)}${Number(value).toFixed(2)}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {allocationEntries.length > 0 && categories.length === 0 && (
            <p className="text-xs text-muted-foreground">
              {countsBlankInFiling
                ? `The offer document leaves the share counts for ${twoWaySplit ? 'each category' : 'institutional and non-institutional investors'} blank, to be filled in after the issue price is fixed. Maximum allottees are worked out from those counts, so they are blank until then.`
                : 'Share counts for each category are not available yet.'}{' '}
              The split above is the percentage of the net offer printed in the offer document or price band advertisement.
            </p>
          )}

          {designatedExchange && (
            <div className="bg-muted/50 rounded-lg p-4">
              <p className="text-sm font-medium text-muted-foreground">
                Designated exchange for the basis of allotment
              </p>
              <p className="text-lg font-bold">{designatedExchange}</p>
            </div>
          )}

          {/* Total Shares Summary */}
          {categories.length > 0 && (
          <div className="bg-primary/5 border border-primary/20 rounded-lg p-4">
            <div className="flex items-center gap-2 mb-1">
              <Users className="h-4 w-4 text-primary" />
              <p className="text-sm font-medium text-muted-foreground">Total Shares Offered</p>
            </div>
            <p className="text-2xl font-bold text-primary">{formatNumber(totalSharesOffered)}</p>
          </div>
          )}

          {/* Category-wise Table */}
          {categories.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b bg-muted/50">
                  <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-left">Category</th>
                  <th className="hidden sm:table-cell px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">Reservation %</th>
                  <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">Shares Offered</th>
                  <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">Max Allottees</th>
                </tr>
              </thead>
              <tbody>
                {categories.map((category, index) => (
                  <tr key={index} className="border-b last:border-0">
                    <td className="px-1.5 py-[7px]">
                      <div>
                        <p className="font-medium">{category.name}</p>
                        <p className="text-xs text-muted-foreground mt-1">{category.description}</p>
                      </div>
                    </td>
                    <td className="hidden sm:table-cell px-1.5 py-[7px] text-right font-semibold text-primary">
                      {calculatePercentage(category.sharesOffered, totalSharesOffered)}
                    </td>
                    <td className="px-1.5 py-[7px] text-right font-medium">
                      {formatNumber(category.sharesOffered)}
                    </td>
                    <td className="px-1.5 py-[7px] text-right text-muted-foreground">
                      {category.allotteesText
                        ? category.allotteesText.map((line) => (
                            <span key={line} className="block whitespace-nowrap">{line}</span>
                          ))
                        : category.maxAllottees ? formatNumber(category.maxAllottees) : 'N/A'}
                    </td>
                  </tr>
                ))}

                {/* Total Row */}
                <tr className="border-t-2 bg-muted/30 font-bold">
                  <td className="px-1.5 py-[7px]">Total</td>
                  <td className="hidden sm:table-cell px-1.5 py-[7px] text-right text-primary">100.00%</td>
                  <td className="px-1.5 py-[7px] text-right">{formatNumber(totalSharesOffered)}</td>
                  <td className="px-1.5 py-[7px]"></td>
                </tr>
              </tbody>
            </table>
          </div>
          )}

          {categories.some((c) => c.allotteesText?.some((line) => line.endsWith('*'))) && (
            <p className="text-xs text-muted-foreground">
              * Calculated by IPODhan: shares reserved divided by the smallest application, rounded down. The offer
              document gives this rule and prints no number.
              {niiMaxAllottees ? ' sNII and bNII are the smaller and larger parts of the non-institutional portion.' : ''}
            </p>
          )}

          {categories.length > 0 && marketMakerShares ? (
            <p className="text-xs text-muted-foreground">
              Excludes the market maker portion of {formatNumber(marketMakerShares)} shares.
            </p>
          ) : null}

          {/* Visual Percentage Bars */}
          {categories.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-semibold mb-3">Reservation Distribution</p>
            {categories.map((category, index) => {
              const percentage = (category.sharesOffered / totalSharesOffered) * 100;
              return (
                <div key={index}>
                  <div className="flex justify-between text-sm mb-1">
                    <span className="text-muted-foreground">{category.name}</span>
                    <span className="font-medium">{percentage.toFixed(2)}%</span>
                  </div>
                  <div className="w-full bg-muted rounded-full h-2">
                    <div
                      className="bg-primary rounded-full h-2 transition-all"
                      style={{ width: `${percentage}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
          )}

          {/* Information Note */}
          <div className="text-xs text-muted-foreground border-t pt-4">
            <p>
              <strong>Note:</strong> Category-wise reservation is as per SEBI guidelines.{' '}
              {noAnchorPortion
                ? 'The offer document says this offer has no anchor investor portion.'
                : !fixedPrice
                  ? 'QIB portion includes anchor investor allocation.'
                  : anchorNotApplicable
                    ? 'A fixed-price offer has no anchor investor round.'
                    : ''}{' '}
              Actual allotment may vary based on subscription demand.
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
