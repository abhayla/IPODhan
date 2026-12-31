/**
 * PromoterHoldingSection Component (Story 11.9)
 * Displays promoter shareholding percentages before and after IPO
 * with equity dilution calculation and visual indicators
 */

'use client';

import { AlertCircle, TrendingDown, Users } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { computeEquityDilution } from '@/lib/utils/kpi-calculations';

/** One promoter as named in the offer document (`promoters`). */
export interface PromoterRowView {
  name: string;
  sharesHeld: number | null;
  /** Weighted average cost of acquisition per share, in rupees. */
  waca: string | null;
  isPromoterGroup?: boolean;
}

/** Promoter acquisitions over a look-back window (`promoter_acquisition_ranges`). */
export interface PromoterAcquisitionRangeView {
  period: string;
  waca: string | null;
  capMultiple: string | null;
  priceLow?: string | null;
  priceHigh?: string | null;
}

interface PromoterHoldingSectionProps {
  fixedPrice?: boolean;
  promoterHoldingPreIssue: number | null;
  promoterHoldingPostIssue: number | null;
  /** Promoter and group holding after the issue at both ends of the price band; used while there is no single figure. */
  postIssueRange?: { floorPct: number; capPct: number } | null;
  /** True only where the documents prove the figure is promoter plus promoter group (OD-308). */
  preIssueProven?: boolean;
  postIssueProven?: boolean;
  /** Before listing, the holding after the issue is what the offer expects, not yet a fact. */
  postIssueExpected?: boolean;
  /** Named promoters with shares held and cost per share. */
  promoters?: PromoterRowView[];
  /** 1Y / 18M / 3Y acquisition windows with their cost and cap multiple. */
  acquisitionRanges?: PromoterAcquisitionRangeView[];
  /** Whether a pre-IPO placement was made (`ipo_details.pre_ipo_placement`). */
  preIpoPlacement?: boolean | null;
  /** Aggregate promoter holding (`ipo_details.promoter_shares_held`). */
  promoterSharesHeld?: number | null;
  /**
   * Promoter / promoter-group share transactions of 1% or more since the DRHP
   * (`ipo_details.promoter_group_transactions_since_drhp`). An EMPTY array is a
   * real answer ("there were none") and renders as such; null renders nothing.
   */
  promoterGroupTransactionsSinceDrhp?: { summary: string }[] | null;
}

const PERIOD_LABELS: Record<string, string> = {
  '1Y': 'Last 1 year',
  '18M': 'Last 18 months',
  '3Y': 'Last 3 years',
};

function parseNum(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : null;
}

function rupees(v: string | number | null | undefined): string {
  const n = parseNum(v);
  return n === null ? '—' : `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

/**
 * Main Promoter Holding Section Component
 */
export function PromoterHoldingSection({
  promoterHoldingPreIssue,
  promoterHoldingPostIssue,
  postIssueRange = null,
  preIssueProven = false,
  postIssueProven = false,
  postIssueExpected = false,
  promoters = [],
  acquisitionRanges = [],
  preIpoPlacement = null,
  promoterSharesHeld = null,
  promoterGroupTransactionsSinceDrhp = null,
  fixedPrice = false,
}: PromoterHoldingSectionProps) {
  const hasPromoterRows = promoters.length > 0;
  const hasRanges = acquisitionRanges.length > 0;
  const hasPromoterNumbers = promoters.some((p) => p.sharesHeld != null || p.waca != null);

  // Case 1: no percentages AND no named promoters - show "not available"
  if (
    promoterHoldingPreIssue === null &&
    promoterHoldingPostIssue === null &&
    !postIssueRange &&
    !hasPromoterRows &&
    !hasRanges
  ) {
    return (
      <Card className="border-dashed">
        <CardContent className="pt-6">
          <div className="flex flex-col items-center justify-center gap-3 text-center py-6">
            <AlertCircle className="h-10 w-10 text-muted-foreground/50" />
            <div>
              <h3 className="text-lg font-semibold text-foreground">
                Promoter Holding Data Not Available
              </h3>
              <p className="text-sm text-muted-foreground mt-1">
                Promoter shareholding information is not yet available for this IPO.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  // Calculate dilution with a plausibility guard: returns null (→ section hidden) for
  // implausible inputs so a bad-unit row can never render an absurd value like "2152%"
  // (blind-QA finding, #89).
  const dilution = computeEquityDilution(promoterHoldingPreIssue, promoterHoldingPostIssue);
  const range = promoterHoldingPostIssue === null ? postIssueRange : null;
  const low = range ? Math.min(range.floorPct, range.capPct).toFixed(2) : null;
  const high = range ? Math.max(range.floorPct, range.capPct).toFixed(2) : null;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Users className="h-5 w-5 text-primary" />
          <CardTitle>Promoter Holding Pattern</CardTitle>
        </div>
      </CardHeader>
      <CardContent>
        <div className="space-y-6">
          {/* Pre-Issue and Post-Issue Holdings */}
          {(promoterHoldingPreIssue !== null || promoterHoldingPostIssue !== null || range) && (
          <div className="grid gap-4 md:grid-cols-2">
            {/* Pre-Issue Holding */}
            <div className="space-y-2 p-4 rounded-lg bg-muted/50">
              <p className="text-sm font-medium text-muted-foreground">
                {preIssueProven ? 'Promoter and Promoter Group' : 'Promoter Holding'}, Pre Issue
              </p>
              {promoterHoldingPreIssue !== null ? (
                <p className="text-2xl font-bold text-foreground">
                  {promoterHoldingPreIssue.toFixed(2)}%
                </p>
              ) : (
                <p className="text-sm text-muted-foreground italic">
                  Pre-IPO data not available
                </p>
              )}
            </div>

            {/* Post-Issue Holding */}
            <div className="space-y-2 p-4 rounded-lg bg-muted/50">
              <p className="text-sm font-medium text-muted-foreground">
                {postIssueProven || range ? 'Promoter and Promoter Group' : 'Promoter Holding'}, Post Issue{postIssueExpected ? ' (expected)' : ''}
              </p>
              {promoterHoldingPostIssue !== null ? (
                <p className="text-2xl font-bold text-foreground">
                  {promoterHoldingPostIssue.toFixed(2)}%
                </p>
              ) : range ? (
                <>
                  <p className="text-2xl font-bold text-foreground" data-testid="post-issue-range">
                    {low === high ? `${low}%` : `${low}% to ${high}%`}
                  </p>
                  {low !== high && (
                    <p className="text-xs text-muted-foreground">Range across the price band</p>
                  )}
                </>
              ) : (
                <p className="text-sm text-muted-foreground italic">
                  Post-IPO data not available yet
                </p>
              )}
            </div>
          </div>
          )}

          {/* Equity Dilution — a neutral stat panel (matches the two above), not
              a colored alert box; only the number carries semantic color (R18 #15) */}
          {dilution !== null && (
            <div className="p-4 rounded-lg bg-muted/50">
              <div className="flex items-start gap-3">
                <div className="flex-1 space-y-2">
                  <div className="flex items-baseline justify-between">
                    <p className="text-sm font-medium text-foreground">
                      Equity Dilution
                    </p>
                    <p
                      className="text-2xl font-bold text-foreground"
                    >
                      {dilution.toFixed(2)}%
                    </p>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Equity dilution represents the reduction in the{' '}
                    {preIssueProven && postIssueProven ? 'promoter and promoter group holding' : 'promoter holding'}{' '}
                    due to the IPO: the holding before the issue minus the holding after it.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Named promoters and their cost of acquisition - the figures the
              offer document publishes alongside the holding percentages. */}
          {hasPromoterRows && (
            <div className="overflow-x-auto">
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm font-semibold">Promoters</p>
                {promoterSharesHeld !== null && promoterSharesHeld !== undefined && (
                  <p className="text-xs text-muted-foreground">
                    Total shares held:{' '}
                    <span className="font-medium text-foreground">
                      {promoterSharesHeld.toLocaleString('en-IN')}
                    </span>
                  </p>
                )}
              </div>
              {hasPromoterNumbers ? (
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-left">Name</th>
                    <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">Shares held</th>
                    <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">Cost per share</th>
                  </tr>
                </thead>
                <tbody>
                  {promoters.map((p) => (
                    <tr key={p.name} className="border-b last:border-0">
                      <td className="px-1.5 py-[7px] font-medium">
                        {p.name}
                        {p.isPromoterGroup && (
                          <span className="ml-2 text-xs text-muted-foreground">
                            (promoter group)
                          </span>
                        )}
                      </td>
                      <td className="px-1.5 py-[7px] text-right">
                        {p.sharesHeld !== null && p.sharesHeld !== undefined
                          ? p.sharesHeld.toLocaleString('en-IN')
                          : '—'}
                      </td>
                      <td className="px-1.5 py-[7px] text-right">{rupees(p.waca)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              ) : (
                <p className="text-sm text-muted-foreground" data-testid="promoter-names">
                  {promoters.map((p) => (p.isPromoterGroup ? `${p.name} (promoter group)` : p.name)).join(', ')}
                </p>
              )}

              {promoterGroupTransactionsSinceDrhp && (
                <div className="mt-4 rounded-md border bg-muted/30 p-3">
                  <p className="text-xs font-semibold mb-1">
                    Promoter-group transactions since the DRHP
                  </p>
                  {promoterGroupTransactionsSinceDrhp.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      None disclosed of 1% or more of the paid-up equity share capital.
                    </p>
                  ) : (
                    <ul className="list-disc pl-4 space-y-1">
                      {promoterGroupTransactionsSinceDrhp.map((t) => (
                        <li key={t.summary} className="text-xs text-muted-foreground">
                          {t.summary}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Acquisitions in the look-back windows SEBI requires the issuer to
              disclose, with the cap price expressed as a multiple of the cost. */}
          {hasRanges && (
            <div className="overflow-x-auto">
              <p className="text-sm font-semibold mb-3">
                Promoter acquisitions before the offer
              </p>
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-left">Period</th>
                    <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">
                      Weighted average cost
                    </th>
                    <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">
                      {fixedPrice ? 'Issue' : 'Cap'} price as a multiple
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {acquisitionRanges.map((r) => (
                    <tr key={r.period} className="border-b last:border-0">
                      <td className="px-1.5 py-[7px] font-medium">
                        {PERIOD_LABELS[r.period] ?? r.period}
                      </td>
                      <td className="px-1.5 py-[7px] text-right">{rupees(r.waca)}</td>
                      <td className="px-1.5 py-[7px] text-right">
                        {parseNum(r.capMultiple) !== null
                          ? `${parseNum(r.capMultiple)!.toFixed(2)}x`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {preIpoPlacement !== null && (
            <div className="p-4 rounded-lg bg-muted/50">
              <p className="text-sm font-medium text-muted-foreground">
                Pre-IPO placement
              </p>
              <p className="text-lg font-bold text-foreground">
                {preIpoPlacement ? 'Yes' : 'No'}
              </p>
            </div>
          )}

          {/* Helper Text */}
          <div className="text-xs text-muted-foreground border-t pt-4">
            <p>
              <strong>Note:</strong> Promoter holding data is sourced from the
              company&apos;s DRHP/RHP documents{range ? ' and the price band advertisement' : ''}. Post-issue percentages reflect the
              shareholding after dilution from the public offering.
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
