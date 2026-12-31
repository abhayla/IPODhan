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

const OTHER_OFFERING = /TENDER|BUY ?-?BACK|\bOFS\b|OFFER FOR SALE|DELIST/;

const clean = (text: string | null | undefined) => (text ?? '').toUpperCase().replace(/\s+/g, ' ').trim();
const namedText = (series: string | null | undefined, issueType: string | null | undefined) =>
  `${clean(series)} | ${clean(issueType)}`;

/** A type we know and leave to other readers. A row skipped for any other reason is a type we cannot read. */
export function isKnownOtherNseOffering(series: string | null | undefined, issueType: string | null | undefined): boolean {
  return OTHER_OFFERING.test(namedText(series, issueType));
}

/**
 * The one rule for a row of NSE's IPO lists (its page and its data service): what the row's own type text
 * names, or `null` when it names nothing we store from a list (tender, buyback, OFS, blank, unknown).
 */
export function nseListRowType(
  series: string | null | undefined,
  issueType: string | null | undefined
): 'IPO' | 'FPO' | 'RIGHTS' | 'NCD' | 'INVITS' | 'REITS' | null {
  const named = namedText(series, issueType);
  if (OTHER_OFFERING.test(named)) return null;
  if (/\bRIGHTS\b|(^| )RI( |$)/.test(named)) return 'RIGHTS';
  if (/\bNCDS?\b|\bDEBT\b/.test(named)) return 'NCD';
  if (/\bINVITS?\b/.test(named)) return 'INVITS';
  if (/\bREITS?\b/.test(named)) return 'REITS';
  if (/\bFPO\b|FOLLOW/.test(named)) return 'FPO';
  return canonicalNseSeries(series) || clean(series) === 'IPO' || clean(issueType) === 'IPO' ? 'IPO' : null;
}
