import { computeValuation, isBelowIssueSize, type ReadTimeValuation } from '@ipodhan/shared/utils/valuation';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { FinancialStatementsRepository } from '@ipodhan/shared/repositories/financial-statements-repository';
import { IpoValuationRepository } from '@ipodhan/shared/repositories/ipo-valuation-repository';
import { gateStatements, type GatedIpo } from '@ipodhan/shared/utils/final-figures';
import { db } from '@/lib/db/index';
import { figureEvidenceOf } from '@/lib/services/final-figures-read';
import { logger } from '@/lib/logger';
import { getRedisClient } from '@/lib/cache/redis-client';
import { IpoDetailsRepository } from '@/lib/repositories/ipo-details-repository';
import { hideNotApplicableRows } from '@/lib/ipo-field-applicability';
import { printedValuation } from './printed-valuation';

export { printedValuation };

type ValuationIpo = Parameters<typeof hideNotApplicableRows>[0] &
  GatedIpo & { id: string; priceRangeMax: number | null; issueSize: string | null };

/** Market cap and P/E for one IPO, loaded for an API route. A read that fails shows blank. */
export async function readTimeValuationFor(
  ipo: ValuationIpo,
  /** Already read by a caller that values many IPOs at once. */
  figureEvidence?: Awaited<ReturnType<typeof figureEvidenceOf>>,
  /** A caller that caches the answer passes true, so a failed read is never stored as a blank figure. */
  strict = false
): Promise<ReadTimeValuation> {
  try {
    const redis = getRedisClient();
    const [details, valuationRows, statements, evidence] = await Promise.all([
      new IpoDetailsRepository(db, redis).findByIPO(ipo.id),
      new IpoValuationRepository(db, redis).listByIpo(ipo.id),
      new FinancialStatementsRepository(db, redis).listByIpo(ipo.id),
      figureEvidence ?? figureEvidenceOf(ipo),
    ]);
    return computeValuation({
      priceCap: ipo.priceRangeMax,
      issueSize: ipo.issueSize,
      sharesPreIssue: hideNotApplicableRows(ipo, 'ipo_details', details)?.sharesPreIssue,
      sharesPostIssue: hideNotApplicableRows(ipo, 'ipo_details', details)?.sharesPostIssue,
      printed: printedValuation(hideNotApplicableRows(ipo, 'ipo_valuation', valuationRows)),
      // EPS and PAT pass the same final-figure rule as the printed table (OD-281, OD-287).
      statements: gateStatements(ipo, hideNotApplicableRows(ipo, 'financial_statements', statements), evidence),
      todayIst: istDayIso(new Date()),
    });
  } catch (error) {
    logger.error({
      ipoId: ipo.id,
      error: error instanceof Error ? error.message : String(error),
    }, '[readTimeValuationFor] valuation inputs could not be read');
    if (strict) throw error;
    return { marketCapCr: null, peRatio: null };
  }
}

/** A served `financial_data` row carries the computed figures, never the stored ones (OD-284). */
export function withReadTimeValuation<T extends object>(
  financialData: T | null,
  valuation: ReadTimeValuation
): (T & { marketCap: string | null; peRatio: string | null }) | null {
  if (!financialData) return null;
  const years = (financialData as { periodYears?: Record<string, number | undefined> }).periodYears;
  // The Chittorgarh P/E is never shown (OD-331), so no served row carries it.
  const { backupPe: _pe, backupPeYear: _year, backupPeCap: _cap, ...served } = financialData as T & Record<string, unknown>;
  return {
    ...(served as T),
    // The P/E is the computed one, so its year is the computed one too.
    ...(years ? { periodYears: { ...years, peRatio: valuation.peFiscalYear } } : {}),
    marketCap: valuation.marketCapCr === null ? null : valuation.marketCapCr.toFixed(2),
    peRatio: valuation.peRatio === null ? null : valuation.peRatio.toFixed(2),
  };
}

/**
 * The printed valuation block agrees with the tiles above it: the cap column is the computed figure,
 * and the floor column (only the document states it) shows only when the cap side was proven.
 * `capCalculated` tells the block that its cap figures are ours, so it never calls them the issuer's.
 */
export function shownValuation<T extends { mcapAtFloor: string | null; mcapAtCap: string | null; peAtFloor: string | null; peAtCap: string | null }>(
  printed: T,
  computed: ReadTimeValuation,
  priceCap: number | null,
  issueSize: string | null
): T & { capCalculated: { priceCap: number | null }; peCapPrinted?: true } {
  const { marketCapCr, peRatio } = computed;
  return {
    ...printed,
    capCalculated: { priceCap },
    ...(computed.pePrinted ? { peCapPrinted: true as const } : {}),
    mcapAtCap: marketCapCr === null ? null : String(Math.round(marketCapCr * 10_000_000)),
    mcapAtFloor:
      marketCapCr === null || printed.mcapAtCap === null || isBelowIssueSize(Number(printed.mcapAtFloor), issueSize)
        ? null
        : printed.mcapAtFloor,
    peAtCap: peRatio === null ? null : String(peRatio),
    // One decision, taken in `computeValuation`: a floor figure it refused is not shown here either.
    peAtFloor: computed.printedPeFloor === undefined ? null : String(computed.printedPeFloor),
    ...(computed.printedPeFrom ? { peFrom: computed.printedPeFrom } : {}),
  };
}
