/**
 * The one place NSE's `series` text is interpreted (E3c). The NSE board sent "EQ" for mainboard
 * issues until early Dec 2026 and sends "EQUITY" since (stored keys read SYMBOL|EQUITY).
 * EQ and EQUITY are the mainboard series, SME is SME; anything else (DEBT, empty, non-text) is null.
 */
export type CanonicalNseSeries = 'EQ' | 'SME';

export function canonicalNseSeries(raw: unknown): CanonicalNseSeries | null {
  if (typeof raw !== 'string') return null;
  const series = raw.trim().toUpperCase();
  if (series === 'EQ' || series === 'EQUITY') return 'EQ';
  if (series === 'SME') return 'SME';
  return null;
}
