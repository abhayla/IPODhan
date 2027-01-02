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

import { Building2, TrendingUp, DollarSign, BarChart, Signal, AlertCircle } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { fiscalYearEnded, partYearLabel, showableRows } from '@ipodhan/shared/utils/statement-period';
import { PredecessorNote } from '@/components/ipo/PredecessorNote';
import { KPICard } from './KPICard';
import { KPIComparisonCard } from './KPIComparisonCard';
import {
  calculateEPSChange,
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
  /** Computed at read time (OD-284); null when it cannot be proven. */
  peRatio?: number | null;
  preIpoEps?: number | null;
  postIpoEps?: number | null;
  ronw?: number | null;
  roe?: number | null;
  netWorth?: number | null;
  /** P/E at the bottom of the price band; absent for a single price. */
  peRatioFloor?: number;
  peBasis?: string;
  /** OD-331: set when the P/E is a printed figure, not our calculation; says where it is printed. */
  peNote?: string;
  /** Computed at read time from one full year's figures (OD-297); absent when blank. */
  epsAfterIssue?: number;
  peAfterIssue?: number;
  earningsYear?: number;
  earningsBasis?: string;
  priceToBook?: number;
  priceToBookFloor?: number;
  bookYear?: number;
  bookBasis?: string;
  /** The full fiscal year behind each period figure (`hideUnprovenPeriodFigures`). */
  periodYears?: Partial<Record<'roe' | 'ronw' | 'preIpoEps' | 'postIpoEps' | 'peRatio', number>>;
}

export interface IPOData {
  priceRangeMax?: number | null;
  issueSize?: number | null;
}

/** One fiscal year of statements, for the DSCR / rent / basis strip. */
export interface StatementKpiView {
  fiscalYear: number;
  periodEnd?: string | null;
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
  /** A fixed-price offer has one price: tooltips name it, not a band. */
  fixedPrice?: boolean;
  /** Said beside the EPS and P/E tiles when their earnings include an earlier business. */
  entityNote?: string | null;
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
  fixedPrice = false,
  entityNote = null,
}: KPIHighlightSectionProps) {
  const priceWord = fixedPrice ? 'issue price' : 'upper price';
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
    peRatio,
    preIpoEps,
    postIpoEps,
    ronw: storedRonw,
    roe: storedRoe,
    netWorth,
    periodYears = {},
    peRatioFloor,
    peBasis,
    peNote,
    epsAfterIssue,
    peAfterIssue,
    earningsYear,
    earningsBasis,
    priceToBook,
    priceToBookFloor,
    bookYear,
    bookBasis,
  } = financialData ?? ({} as FinancialData);
  const roe = stated?.roe ?? storedRoe;
  const ronw = stated?.ronw ?? storedRonw;
  const named = (label: string, year: number | undefined, basis?: string) =>
    year ? `${label}, FY${year}${basis ? `, ${basis}` : ''}` : label;
  // A figure the offer document states names its own year and basis.
  const returnTitle = (label: string, value: number | null | undefined, year: number | undefined) =>
    stated && value !== null && value !== undefined
      ? named(label, stated.fiscalYear, stated.basis)
      : named(label, year);

  // Calculate derived metrics
  const epsChange = calculateEPSChange(preIpoEps ?? null, postIpoEps ?? null);

  // A tile is shown only when it has a value; a zero is a value.
  const num = (v: number | null | undefined) => (v === null || v === undefined ? null : Number(v));
  const showMarketCap = num(marketCap) !== null;
  const showRoe = num(roe) !== null;
  const showRonw = num(ronw) !== null;
  const showEps = num(preIpoEps) !== null || num(postIpoEps) !== null;
  const showPe = num(peRatio) !== null;
  // The document's own post-issue EPS, when we hold it, is the one the comparison card shows.
  const showEpsAfter = num(epsAfterIssue) !== null && num(postIpoEps) === null;
  const showPeAfter = num(peAfterIssue) !== null;
  const showPb = num(priceToBook) !== null;
  const hasAnyData = showMarketCap || showRoe || showRonw || showEps || showPe || showEpsAfter || showPeAfter || showPb;
  const range = (low: number | undefined, high: number) =>
    low === undefined || low === high ? formatRatio(high) : `${formatRatio(low)} to ${formatRatio(high)}`;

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
              title={returnTitle('Return on Equity (ROE)', stated?.roe, periodYears.roe)}
              value={formatPercentage(num(roe))}
              tooltip="Return on Equity - measures profitability relative to shareholder equity."
            />
          )}

          {/* 3. Return on Net Worth (RoNW) */}
          {showRonw && (
            <KPICard
              icon={DollarSign}
              title={returnTitle('Return on Net Worth (RoNW)', stated?.ronw, periodYears.ronw)}
              value={formatPercentage(num(ronw))}
              tooltip="Return on Net Worth - net profit as percentage of net worth. Similar to ROE, it shows how effectively the company uses its net worth to generate profits."
            />
          )}

          {/* 5. EPS Comparison (Pre vs Post) */}
          {showEps && (
            <KPIComparisonCard
              icon={Signal}
              title="EPS Comparison"
              preLabel={named('Pre-IPO EPS', periodYears.preIpoEps)}
              preValue={formatEPS(num(preIpoEps))}
              postLabel={named('Post-IPO EPS', periodYears.postIpoEps)}
              postValue={formatEPS(num(postIpoEps))}
              changePercent={epsChange}
              tooltip="Earnings Per Share comparison before and after IPO. New shares, if the offer issues any, add to the share count; an offer for sale on its own issues none."
            />
          )}

          {/* 6. P/E at the upper price */}
          {showPe && (
            <KPICard
              icon={BarChart}
              title={named('Price-to-Earnings (P/E)', periodYears.peRatio, peBasis)}
              value={range(peRatioFloor, num(peRatio)!)}
              note={peNote}
              tooltip={
                peNote
                  ? `Price-to-earnings at the ${priceWord}, as published by the source named below the figure.`
                  : `Price divided by the diluted earnings per share of the latest full financial year${fixedPrice ? '' : ', from the bottom to the top of the price band'}. Not shown for a loss.`
              }
            />
          )}

          {showEpsAfter && (
            <KPICard
              icon={Signal}
              title={named('EPS after the issue', earningsYear, earningsBasis)}
              value={formatEPS(num(epsAfterIssue))}
              tooltip="Calculated by IPODhan: profit of the named full year divided by the number of shares after the issue. Not shown for a loss."
            />
          )}

          {showPeAfter && (
            <KPICard
              icon={BarChart}
              title={named('P/E after the issue', earningsYear, earningsBasis)}
              value={formatPE(num(peAfterIssue))}
              tooltip={`Calculated by IPODhan: the ${priceWord} divided by the named year's profit per share after the issue (the same as market cap divided by that profit).`}
            />
          )}

          {showPb && (
            <KPICard
              icon={BarChart}
              title={named('Price to book', bookYear, bookBasis)}
              value={range(priceToBookFloor, num(priceToBook)!)}
              tooltip="Calculated by IPODhan: price divided by the net asset value per share at the end of the named year, before the money raised in this issue."
            />
          )}
        </div>

        {(showEps || showPe || showEpsAfter || showPeAfter) && <PredecessorNote text={entityNote} />}

        {/* Extras the offer document publishes that the six cards above do not
            carry: debt service cover, rent, the reporting basis, and the
            concentration percentages quoted in the risk factors. */}
        {statementExtras}

        {/* Footer Note */}
        <div className="mt-6 text-xs text-muted-foreground border-t pt-4">
          <p>
            <strong>Note:</strong> KPI data comes from the company&apos;s reported financial figures and share counts; each figure names its year.
            Pre-IPO metrics reflect the company&apos;s position before the offering and post-IPO metrics its position after it.
            An offer for sale on its own issues no new shares. All values are approximate and should be used for informational
            purposes only.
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
  const years = showableRows(statements).sort((a, b) => a.fiscalYear - b.fiscalYear);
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
                    {partYearLabel(y.periodEnd) ?? `FY${y.fiscalYear}`}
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
                  {k.fiscalYear ? ` (${fiscalYearEnded(k.fiscalYear) ? '' : 'part of '}FY${k.fiscalYear})` : ''}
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
