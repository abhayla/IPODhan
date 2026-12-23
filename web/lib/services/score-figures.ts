/**
 * The score's financial inputs, resolved as the IPO page resolves them: the offer document's statements
 * first, the P/E worked out when read (OD-284), the ratios as the page prints them. No other store is read,
 * and a figure the page would not show does not score.
 */
import { computeValuation } from '@ipodhan/shared/utils/valuation';
import { sanitizeFinancialRatios, sanitizeStatementRows } from '@ipodhan/shared/utils/financial-sanity';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { hideUnprovenPeriodFigures } from '@ipodhan/shared/utils/kpi-period';
import { UNIT_DIVISOR, statedReturns, withDocumentRatios, withoutAdminFinal } from '@/lib/ipo-detail/document-financials';
import { printedValuation } from './printed-valuation';
import type { IPODataBundle } from './ipo-scoring-realtime';

export interface ScoreFigures {
  revenuePrior: number | null;
  revenueLatest: number | null;
  profitLatest: number | null;
  roe: number | null;
  peRatio: number | null;
}

type Statement = IPODataBundle['statements'][number];

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const toCrore = (v: unknown, unit: string): number | null => {
  const n = num(v);
  const divisor = UNIT_DIVISOR[unit];
  return n === null || !divisor ? null : n / divisor;
};

/** The latest two full years, only when they are consecutive: a part year is never a year. */
function latestPair(statements: readonly Statement[], todayIst: string): [Statement?, Statement?] {
  const full = statements.filter(
    (s) => (!s.periodEnd || s.periodEnd.endsWith('-03-31')) && `${s.fiscalYear}-03-31` < todayIst
  );
  const ofYear = (year: number) => {
    const rows = full.filter((s) => s.fiscalYear === year);
    return rows.find((s) => s.basis === 'RESTATED') ?? rows[0];
  };
  if (full.length === 0) return [];
  const latest = Math.max(...full.map((s) => s.fiscalYear));
  const prior = ofYear(latest - 1);
  const last = ofYear(latest);
  // Growth is never measured across a restated and a standalone set of figures.
  return [prior && prior.basis === last.basis ? prior : undefined, last];
}

export function scoreFigures(data: IPODataBundle, now: Date): ScoreFigures {
  const { ipo, financial, statements, valuationRows } = data;
  const priceCap = ipo.priceRangeMax;
  const todayIst = istDayIso(now);

  const [prior, latest] = latestPair(sanitizeStatementRows(statements, { priceCap }).rows, todayIst);
  let revenuePrior = prior ? toCrore(prior.revenue, prior.unit) : null;
  let revenueLatest = latest ? toCrore(latest.revenue, latest.unit) : null;
  let profitLatest = latest ? toCrore(latest.pat, latest.unit) : null;
  // The page also charts financial_data's years; they stand in only as a whole set.
  if (revenuePrior === null || revenueLatest === null || profitLatest === null) {
    const charted = [num(financial?.revenueFy2023), num(financial?.revenueFy2024), num(financial?.profitFy2024)];
    const noStatementFigure = revenuePrior === null && revenueLatest === null && profitLatest === null;
    if (noStatementFigure || charted.every((v) => v !== null)) [revenuePrior, revenueLatest, profitLatest] = charted;
  }

  // Same order as the page: a return with no proven full year behind it neither prints nor scores.
  const shown = hideUnprovenPeriodFigures(
    withDocumentRatios(sanitizeFinancialRatios(financial, { priceCap, statements }), statements),
    statements
  );
  const { peRatio } = computeValuation({
    priceCap,
    issueSize: ipo.issueSize,
    sharesPostIssue: null,
    printed: printedValuation(valuationRows),
    statements,
    todayIst,
  });

  // As on the tiles: the return the offer document states wins, unless an admin saved one (E-roe-tile-blank).
  const stated = withoutAdminFinal(statedReturns(statements), financial);
  const roe = shown ? num(stated?.roe ?? shown.roe) : null;

  return { revenuePrior, revenueLatest, profitLatest, roe, peRatio };
}
