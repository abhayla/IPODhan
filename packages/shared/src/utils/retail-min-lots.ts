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
