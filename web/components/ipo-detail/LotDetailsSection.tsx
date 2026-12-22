/**
 * Lot Details Section
 * Displays IPO lot size, price range, and investment calculations
 *
 * Features:
 * - Lot size and shares per lot
 * - Price band (min-max)
 * - Min/Max investment calculations
 * - Face value
 * - Min bid quantity (if available)
 *
 * @component
 */

import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatPriceBand } from '@/lib/utils/kpi-formatters';
import { computeBidTiers } from '@/lib/utils/bid-tiers';
import { Calculator } from 'lucide-react';

interface LotDetailsSectionProps {
  lotSize: number | null;
  priceRangeMin: number | null;
  priceRangeMax: number | null;
  faceValue: number | null;
  minBidQuantity?: number | null;
  /** Lots in the smallest retail application (retailMinLots); null = not verified, table hidden. */
  minRetailLots?: number | null;
  /** Mainboard shows one retail row, "1 to 13 lots", instead of a min and a max row. */
  mainboard?: boolean;
}

/**
 * Format number with Indian numbering system
 */
function formatNumber(value: number): string {
  return value.toLocaleString('en-IN');
}

/**
 * Format currency with ₹ symbol
 */
function formatCurrency(value: number): string {
  return `₹${formatNumber(value)}`;
}

export function LotDetailsSection({
  lotSize,
  priceRangeMin,
  priceRangeMax,
  faceValue,
  minBidQuantity,
  minRetailLots = 1,
  mainboard = false,
}: LotDetailsSectionProps) {
  // Don't render if essential data is missing
  if (!lotSize || !priceRangeMin || !priceRangeMax) {
    return null;
  }

  // Calculate investment amounts
  const minInvestment = lotSize * priceRangeMin;
  const maxInvestment = lotSize * priceRangeMax;

  // Bid-tier application table (Retail / sNII / bNII), valued at the upper band.
  const tiers =
    minRetailLots === null ? null : computeBidTiers(lotSize, priceRangeMax, minRetailLots);
  const retailRows = !tiers
    ? []
    : mainboard
      ? [{
          label: 'Retail',
          lots: tiers.retail.max.lots === tiers.retail.min.lots ? `${tiers.retail.min.lots}` : `${tiers.retail.min.lots} to ${tiers.retail.max.lots}`,
          shares: tiers.retail.max.shares === tiers.retail.min.shares ? formatNumber(tiers.retail.min.shares) : `${formatNumber(tiers.retail.min.shares)} to ${formatNumber(tiers.retail.max.shares)}`,
          amount: tiers.retail.max.amount === tiers.retail.min.amount ? formatCurrency(tiers.retail.min.amount) : `${formatCurrency(tiers.retail.min.amount)} to ${formatCurrency(tiers.retail.max.amount)}`,
        }]
      : [
          { label: 'Retail (min)', t: tiers.retail.min },
          { label: 'Retail (max)', t: tiers.retail.max },
        ].map(({ label, t }) => ({ label, lots: formatNumber(t.lots), shares: formatNumber(t.shares), amount: formatCurrency(t.amount) }));
  const tierRows = tiers
    ? [
        ...retailRows,
        ...[
          { label: 'S-HNI (min)', t: tiers.sNii.min },
          { label: 'S-HNI (max)', t: tiers.sNii.max },
          { label: 'B-HNI (min)', t: tiers.bNii.min },
        ].map(({ label, t }) => ({ label, lots: formatNumber(t.lots), shares: formatNumber(t.shares), amount: formatCurrency(t.amount) })),
      ]
    : [];

  if (tierRows.length === 0) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Calculator className="h-5 w-5" />
          IPO lot size
        </CardTitle>
      </CardHeader>
      <CardContent>
        {/* Spec D4.4: this card is the APPLICATION MATRIX only — lot size,
            price band, min investment and face value already live in the fact
            ribbon + IPO Details (round-8 scorer flagged the triplication). */}

        {/* Bid-Tier Application Table (Retail / S-HNI / B-HNI) */}
        {tierRows.length > 0 && (
          <div>
            <p className="text-sm font-semibold text-muted-foreground mb-3">
              Application by Investor Category (at upper band)
            </p>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[13px]">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground ">Application</th>
                    <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">Lots</th>
                    <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">Shares</th>
                    <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {tierRows.map((row) => (
                    <tr key={row.label} className="border-b last:border-0">
                      <td className="px-1.5 py-[7px] font-medium">{row.label}</td>
                      <td className="px-1.5 py-[7px] text-right">{row.lots}</td>
                      <td className="px-1.5 py-[7px] text-right">{row.shares}</td>
                      <td className="px-1.5 py-[7px] text-right font-semibold">{row.amount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {minRetailLots !== null && (
          <p className="mt-4 text-xs text-muted-foreground">
            Retail investors can apply for {minRetailLots === 1 ? '1 lot' : `${minRetailLots} lots`} (minimum)
            up to their investment capacity; the amount stays blocked in your bank account until allotment.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
