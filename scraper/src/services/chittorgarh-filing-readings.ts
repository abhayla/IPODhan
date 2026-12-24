/**
 * D104: ratios, net asset value and reserves the filing prints once, as read from its stored page text by the ratio
 * reader. A reading is never stored or shown on its own: it only proves the same figure on the Chittorgarh page.
 * The reader is not wired here yet; with no readings the cells stay blank.
 */
export type ReadingField = 'roe' | 'ronw' | 'roce' | 'nav' | 'reserves';

export interface FilingReading {
  field: ReadingField;
  period_end: string;
  basis: 'consolidated' | 'standalone' | null;
  /** Reserves in crore, the others as printed. */
  value: number;
}

/**
 * Does the filing print exactly `value` for this figure and period? Every reading of that figure on that basis must
 * give it: two that differ prove nothing.
 */
export function readingProves(
  readings: readonly FilingReading[],
  field: ReadingField,
  periodEnd: string,
  consolidated: boolean | null,
  value: number,
): boolean {
  const basis = consolidated === null ? null : consolidated ? 'consolidated' : 'standalone';
  const same = readings.filter(
    (r) => r.field === field && r.period_end === periodEnd && (basis === null || r.basis === null || r.basis === basis),
  );
  return same.length > 0 && same.every((r) => Math.abs(r.value - value) <= 0.001);
}
