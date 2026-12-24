import {
  LIMIT_KEYS,
  activeLimit,
  type RegulatoryLimitRow,
} from '../write-path/regulatory-limits';

/**
 * Lots in the smallest application a retail investor can make.
 *
 * Mainboard: always 1 lot. SME: the verified `min_application.min_lots` row in force on `onDate`
 * (SEBI ICDR reg 267, 2 lots from 2025-03-08). null = no verified row says, so a reader shows
 * blank rather than a one-lot guess (D37: the number lives in regulatory_limits, never in code).
 */
export function retailMinLots(
  rows: readonly RegulatoryLimitRow[],
  segment: string | null | undefined,
  onDate: string | null,
): number | null {
  if (segment !== 'SME') return 1;
  const row = activeLimit(rows, LIMIT_KEYS.minApplication, 'SME', onDate);
  const lots = row?.verified ? row.value.min_lots : undefined;
  return typeof lots === 'number' && Number.isInteger(lots) && lots >= 1 ? lots : null;
}

/**
 * Which rule an individual's application follows.
 *
 * `sme_individual`: the SME two-lot rule (SEBI ICDR reg 253 and 267; NSE circular IPO68604):
 * exactly `min_lots` lots, above Rs 2 lakh; a larger bid is non-institutional.
 * `retail`: up to Rs 2 lakh (mainboard, and SME issues before the two-lot rule).
 * `unknown`: no verified row, so a reader states no limit.
 */
export type IndividualCategory = 'retail' | 'sme_individual' | 'unknown';

export function individualCategory(
  rows: readonly RegulatoryLimitRow[],
  segment: string | null | undefined,
  onDate: string | null,
): IndividualCategory {
  if (segment !== 'SME') return 'retail';
  const row = activeLimit(rows, LIMIT_KEYS.minApplication, 'SME', onDate);
  if (!row?.verified) return 'unknown';
  return retailMinLots(rows, segment, onDate) === null ? 'retail' : 'sme_individual';
}
