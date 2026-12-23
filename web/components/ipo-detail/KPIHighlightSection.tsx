/**
 * KPIHighlightSection Component (Story 11.11)
 * Displays critical financial KPIs in a prominent, visually distinct section
 * Features:
 * - 6 key metrics (Market Cap, ROE, RoNW, P/BV, EPS Comparison, P/E Comparison)
 * - Responsive grid: as many columns as fit a tile of 15rem (the section also sits in a narrow column)
 * - Pre/Post IPO comparisons with change percentages
 * - Color-coded indicators
 */

'use client';

import { Building2, TrendingUp, DollarSign, BarChart, Banknote, Signal, AlertCircle } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { KPICard } from './KPICard';
import { KPIComparisonCard } from './KPIComparisonCard';
import {
  calculatePreIPO_PE,
  calculatePostIPO_PE,
  calculateEPSChange,
  calculatePEChange,
  calculatePriceToBook,
} from '@/lib/utils/kpi-calculations';
import {
  formatMarketCap,
  formatPercentage,
  formatRatio,
  formatEPS,
  formatPE,
} from '@/lib/utils/kpi-formatters';
import { hasStatementFigure, UNIT_DIVISOR, type StatedReturns } from '@/lib/ipo-detail/document-financials';

export interface FinancialData {
  marketCap?: number | null;
  preIpoEps?: number | null;
  postIpoEps?: number | null;
  ronw?: number | null;
  roe?: number | null;
  netWorth?: number | null;
}

export interface IPOData {
  priceRangeMax?: number | null;
  issueSize?: number | null;
}

/** One fiscal year of statements, for the DSCR / rent / basis strip. */
export interface StatementKpiView {
  fiscalYear: number;
  basis: string;
  unit: string;
  dscr: string | null;
  rentExpense: string | null;
}

/** A concentration percentage stated in a risk factor (`ipo_risk_factors.kpis`). */
export interface ConcentrationKpiView {
  label: string;
  valuePct: number;
  fiscalYear: number | null;
}

export interface KPIHighlightSectionProps {
  financialData: FinancialData | null;
  ipoData: IPOData | null;
  /** Per-year statement extras (DSCR, rent, reporting basis). */
  statements?: StatementKpiView[];
  /** ROE / RoNW the offer document states; they stand over the stored ones and name their year. */
  stated?: StatedReturns | null;
  /** Customer / product / geography concentration, from the risk factors. */
  concentrationKpis?: ConcentrationKpiView[];
}

function toNumberOrNull(v: string | null): number | null {
  if (v === null || v === '') return null;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Main KPI Highlight Section Component
 */
export function KPIHighlightSection({
  financialData,
  ipoData,
  statements: allStatements = [],
  concentrationKpis = [],
  stated = null,
}: KPIHighlightSectionProps) {
  const statements = allStatements.filter(hasStatementFigure);
  const statementExtras = (
    <StatementAndConcentrationKpis
      statements={statements}
      concentrationKpis={concentrationKpis}
    />
  );
  const hasExtras =
    statements.some((s) => s.dscr !== null || s.rentExpense !== null || Boolean(s.basis)) ||
    concentrationKpis.length > 0;

  // Case 1: No data available
  if ((!financialData || !ipoData) && !hasExtras && !stated) {
    return (
      <Card className="border-dashed">
        <CardContent className="pt-6">
          <div className="flex flex-col items-center justify-center gap-3 text-center py-6">
            <AlertCircle className="h-10 w-10 text-muted-foreground/50" />
            <div>
              <h3 className="text-lg font-semibold text-foreground">
                KPI Data Not Available
              </h3>
              <p className="text-sm text-muted-foreground mt-1">
                Key performance indicators are not yet available for this IPO.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  // Extract values
  const {
    marketCap,
    preIpoEps,
    postIpoEps,
    ronw: storedRonw,
    roe: storedRoe,
    netWorth,
  } = financialData ?? ({} as FinancialData);
  const roe = stated?.roe ?? storedRoe;
  const ronw = stated?.ronw ?? storedRonw;
  const named = (label: string, value: number | null | undefined) =>
    stated && value !== null && value !== undefined
      ? `${label}, FY${String(stated.fiscalYear).slice(-2)}, ${stated.basis}`
      : label;

  const { priceRangeMax, issueSize } = ipoData ?? ({} as IPOData);

  // Calculate derived metrics
  const preIPO_PE = calculatePreIPO_PE(priceRangeMax ?? null, preIpoEps ?? null);
  const postIPO_PE = calculatePostIPO_PE(priceRangeMax ?? null, postIpoEps ?? null);
  const epsChange = calculateEPSChange(preIpoEps ?? null, postIpoEps ?? null);
  const peChange = calculatePEChange(preIPO_PE, postIPO_PE);

  // Calculate P/BV (Price-to-Book Value)
  // Note: This is a simplified calculation. Ideally, we'd need total shares
  // For now, we'll use issueSize and priceRangeMax as a proxy
  const totalShares = issueSize && priceRangeMax
    ? issueSize / priceRangeMax // issueSize is in rupees (GitHub #9); shares = size / price
    : null;
  const priceToBook = calculatePriceToBook(priceRangeMax ?? null, netWorth ?? null, totalShares);

  // A tile is shown only when it has a value; a zero is a value.
  const num = (v: number | null | undefined) => (v === null || v === undefined ? null : Number(v));
  const showMarketCap = num(marketCap) !== null;
  const showRoe = num(roe) !== null;
  const showRonw = num(ronw) !== null;
  const showPriceToBook = priceToBook !== null;
  const showEps = num(preIpoEps) !== null || num(postIpoEps) !== null;
  const showPe = preIPO_PE !== null || postIPO_PE !== null;
  const hasAnyData = showMarketCap || showRoe || showRonw || showPriceToBook || showEps || showPe;

  if (!hasAnyData && !hasExtras) {
    return (
      <Card className="border-dashed">
        <CardContent className="pt-6">
          <div className="flex flex-col items-center justify-center gap-3 text-center py-6">
            <AlertCircle className="h-10 w-10 text-muted-foreground/50" />
            <div>
              <h3 className="text-lg font-semibold text-foreground">
                KPI Data Not Available
              </h3>
              <p className="text-sm text-muted-foreground mt-1">
                Financial metrics are being updated. Please check back later.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <CardTitle>Key Performance Indicators</CardTitle>
        </div>
        <p className="text-sm text-muted-foreground mt-1">
          Critical financial metrics to evaluate the company&apos;s health and IPO valuation
        </p>
      </CardHeader>
      <CardContent>
        <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))]">
          {/* 1. Market Capitalization */}
          {showMarketCap && (
            <KPICard
              icon={Building2}
              title="Market Capitalization"
              value={formatMarketCap(marketCap)}
              tooltip="Post-IPO market capitalization based on issue price. This represents the total market value of the company's outstanding shares after the IPO."
            />
          )}

          {/* 2. Return on Equity (ROE) */}
          {showRoe && (
            <KPICard
              icon={TrendingUp}
              title={named('Return on Equity (ROE)', stated?.roe)}
              value={formatPercentage(num(roe))}
              tooltip="Return on Equity - measures profitability relative to shareholder equity."
            />
          )}

          {/* 3. Return on Net Worth (RoNW) */}
          {showRonw && (
            <KPICard
              icon={DollarSign}
              title={named('Return on Net Worth (RoNW)', stated?.ronw)}
              value={formatPercentage(num(ronw))}
              tooltip="Return on Net Worth - net profit as percentage of net worth. Similar to ROE, it shows how effectively the company uses its net worth to generate profits."
            />
          )}

          {/* 4. Price-to-Book Value (P/BV) */}
          {showPriceToBook && (
            <KPICard
              icon={Banknote}
              title="Price-to-Book Value"
              value={formatRatio(priceToBook)}
              tooltip="Price-to-Book Value ratio - market price relative to book value. A ratio > 1 means the market values the company higher than its book value."
            />
          )}

          {/* 5. EPS Comparison (Pre vs Post) */}
          {showEps && (
            <KPIComparisonCard
              icon={Signal}
              title="EPS Comparison"
              preLabel="Pre-IPO EPS"
              preValue={formatEPS(num(preIpoEps))}
              postLabel="Post-IPO EPS"
              postValue={formatEPS(num(postIpoEps))}
              changePercent={epsChange}
              tooltip="Earnings Per Share comparison before and after IPO. This shows the impact of IPO dilution on per-share earnings."
            />
          )}

          {/* 6. P/E Ratio Comparison (Pre vs Post) */}
          {showPe && (
            <KPIComparisonCard
              icon={BarChart}
              title="P/E Ratio Comparison"
              preLabel="Pre-IPO P/E"
              preValue={formatPE(preIPO_PE)}
              postLabel="Post-IPO P/E"
              postValue={formatPE(postIPO_PE)}
              changePercent={peChange}
              tooltip="Price-to-Earnings ratio comparison before and after IPO. The new shares change earnings per share, so the two figures differ."
            />
          )}
        </div>

        {/* Extras the offer document publishes that the six cards above do not
            carry: debt service cover, rent, the reporting basis, and the
            concentration percentages quoted in the risk factors. */}
        {statementExtras}

        {/* Footer Note */}
        <div className="mt-6 text-xs text-muted-foreground border-t pt-4">
          <p>
            <strong>Note:</strong> KPI data is calculated based on financial statements from the company&apos;s DRHP/RHP documents.
            Pre-IPO metrics reflect the company&apos;s position before the offering, while post-IPO metrics account for dilution
            from new shares issued. All values are approximate and should be used for informational purposes only.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * DSCR / rent / reporting basis per fiscal year, plus the concentration
 * percentages the risk factors state. Renders nothing when neither exists.
 */
function StatementAndConcentrationKpis({
  statements,
  concentrationKpis,
}: {
  statements: StatementKpiView[];
  concentrationKpis: ConcentrationKpiView[];
}) {
  const years = [...statements].sort((a, b) => a.fiscalYear - b.fiscalYear);
  const hasDscr = years.some((y) => toNumberOrNull(y.dscr) !== null);
  const hasRent = years.some((y) => toNumberOrNull(y.rentExpense) !== null);
  const bases = Array.from(new Set(years.map((y) => y.basis).filter(Boolean)));

  if (!hasDscr && !hasRent && bases.length === 0 && concentrationKpis.length === 0) {
    return null;
  }

  return (
    <div className="mt-6 space-y-4 border-t pt-6">
      {(hasDscr || hasRent) && (
        <div className="overflow-x-auto">
          <p className="text-sm font-semibold mb-3">Other reported metrics</p>
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-left">Metric</th>
                {years.map((y) => (
                  <th key={y.fiscalYear} className="px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground text-right">
                    FY{y.fiscalYear}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {hasDscr && (
                <tr className="border-b last:border-0">
                  <td className="px-1.5 py-[7px]">Debt service coverage ratio (DSCR)</td>
                  {years.map((y) => {
                    const v = toNumberOrNull(y.dscr);
                    return (
                      <td key={y.fiscalYear} className="px-1.5 py-[7px] text-right font-medium">
                        {v === null ? '—' : v.toFixed(2)}
                      </td>
                    );
                  })}
                </tr>
              )}
              {hasRent && (
                <tr className="border-b last:border-0">
                  <td className="px-1.5 py-[7px]">Rent expense (₹ Cr)</td>
                  {years.map((y) => {
                    const v = toNumberOrNull(y.rentExpense);
                    const divisor = UNIT_DIVISOR[y.unit] ?? 1;
                    return (
                      <td key={y.fiscalYear} className="px-1.5 py-[7px] text-right font-medium">
                        {v === null
                          ? '—'
                          : (v / divisor).toLocaleString('en-IN', {
                              maximumFractionDigits: 2,
                            })}
                      </td>
                    );
                  })}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {bases.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Reported on a{' '}
          <strong>{bases.map((b) => b.toLowerCase()).join(' / ')}</strong> basis.
        </p>
      )}

      {concentrationKpis.length > 0 && (
        <div>
          <p className="text-sm font-semibold mb-3">Concentration</p>
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {concentrationKpis.map((k, i) => (
              <div key={`${k.label}-${i}`} className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">
                  {k.label}
                  {k.fiscalYear ? ` (FY${k.fiscalYear})` : ''}
                </p>
                <p className="text-lg font-bold">{k.valuePct.toFixed(2)}%</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
