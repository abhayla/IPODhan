import { computeValuation, type ReadTimeValuation } from '@ipodhan/shared/utils/valuation';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { FinancialStatementsRepository } from '@ipodhan/shared/repositories/financial-statements-repository';
import { IpoValuationRepository } from '@ipodhan/shared/repositories/ipo-valuation-repository';
import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { IpoDetailsRepository } from '@/lib/repositories/ipo-details-repository';
import { hideNotApplicableRows } from '@/lib/ipo-field-applicability';

type ValuationIpo = Parameters<typeof hideNotApplicableRows>[0] & { id: string; priceRangeMax: number | null };

/** The prospectus supersedes the price band advert when both printed a valuation. */
export function printedValuation<T extends { pricingEvent: string }>(rows: readonly T[]): T | null {
  return rows.find((v) => v.pricingEvent === 'PROSPECTUS') ?? rows.find((v) => v.pricingEvent === 'PRICE_BAND_AD') ?? null;
}

/** Market cap and P/E for one IPO, loaded for an API route. A read that fails shows blank. */
export async function readTimeValuationFor(ipo: ValuationIpo): Promise<ReadTimeValuation> {
  try {
    const redis = getRedisClient();
    const [details, valuationRows, statements] = await Promise.all([
      new IpoDetailsRepository(db, redis).findByIPO(ipo.id),
      new IpoValuationRepository(db, redis).listByIpo(ipo.id),
      new FinancialStatementsRepository(db, redis).listByIpo(ipo.id),
    ]);
    return computeValuation({
      priceCap: ipo.priceRangeMax,
      sharesPostIssue: hideNotApplicableRows(ipo, 'ipo_details', details)?.sharesPostIssue,
      printed: printedValuation(hideNotApplicableRows(ipo, 'ipo_valuation', valuationRows)),
      statements: hideNotApplicableRows(ipo, 'financial_statements', statements),
      todayIst: istDayIso(new Date()),
    });
  } catch {
    return { marketCapCr: null, peRatio: null };
  }
}

/** A served `financial_data` row carries the computed figures, never the stored ones (OD-284). */
export function withReadTimeValuation<T extends object>(
  financialData: T | null,
  valuation: ReadTimeValuation
): (T & { marketCap: string | null; peRatio: string | null }) | null {
  if (!financialData) return null;
  return {
    ...financialData,
    marketCap: valuation.marketCapCr === null ? null : valuation.marketCapCr.toFixed(2),
    peRatio: valuation.peRatio === null ? null : valuation.peRatio.toFixed(2),
  };
}

/**
 * The printed valuation block agrees with the tiles above it: the cap column is the computed figure,
 * and the floor column (only the document states it) shows only when the cap side was proven.
 */
export function shownValuation<T extends { mcapAtFloor: string | null; mcapAtCap: string | null; peAtFloor: string | null; peAtCap: string | null }>(
  printed: T,
  computed: ReadTimeValuation
): T {
  const { marketCapCr, peRatio } = computed;
  return {
    ...printed,
    mcapAtCap: marketCapCr === null ? null : String(Math.round(marketCapCr * 10_000_000)),
    mcapAtFloor: marketCapCr === null || printed.mcapAtCap === null ? null : printed.mcapAtFloor,
    peAtCap: peRatio === null ? null : String(peRatio),
    peAtFloor: peRatio === null || printed.peAtCap === null ? null : printed.peAtFloor,
  };
}
