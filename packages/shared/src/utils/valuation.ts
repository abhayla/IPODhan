import { sanitizeStatementRows } from './financial-sanity';

/**
 * Market cap and P/E, worked out when a page or API is read and never stored (D51, OD-284).
 *
 * Market cap = shares after the issue x upper price. P/E = upper price / diluted EPS of the latest
 * full fiscal year. The figure the offer document prints is a cross-check: a mismatch shows blank.
 */
export interface ValuationStatement {
  fiscalYear: number;
  basis: string;
  periodEnd?: string | null;
  epsDiluted: string | number | null;
  pat: string | number | null;
}

export interface PrintedValuation {
  priceCap: string | number | null;
  /** Rupees (ipo_valuation.mcap_at_cap). */
  mcapAtCap: string | number | null;
  peAtCap: string | number | null;
}

export interface ValuationInputs {
  priceCap: number | string | null | undefined;
  /** Rupees (ipos.issue_size). */
  issueSize: number | string | null | undefined;
  sharesPostIssue: number | null | undefined;
  printed: PrintedValuation | null | undefined;
  statements: readonly ValuationStatement[];
  /** YYYY-MM-DD in IST: a fiscal year that has not ended by then is a part year. */
  todayIst: string;
}

export interface ReadTimeValuation {
  marketCapCr: number | null;
  peRatio: number | null;
  /** E-kpi-part-year-return: the full fiscal year whose earnings the P/E uses; absent without a P/E. */
  peFiscalYear?: number;
}

// Printed figures are rounded: market cap to two decimals of a million, P/E to two decimals.
const MCAP_TOLERANCE = 0.005;
const PE_TOLERANCE = 0.01;
const MAX_PE = 1000;
const RUPEES_PER_CRORE = 10_000_000;

function num(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** The issue's shares are part of the shares after it, so a market cap below the issue size is wrong. */
export function isBelowIssueSize(mcapRupees: number, issueSize: string | number | null | undefined): boolean {
  const size = num(issueSize);
  return size !== null && mcapRupees < size;
}

const agrees = (computed: number, printed: number | null, tolerance: number): boolean =>
  printed === null || Math.abs(computed / printed - 1) <= tolerance;

/** The latest full fiscal year's statement; an April to March year ends 31 March of `fiscalYear`. */
function latestFullYear(statements: readonly ValuationStatement[], todayIst: string): ValuationStatement | null {
  const full = statements.filter(
    (s) => (!s.periodEnd || s.periodEnd.endsWith('-03-31')) && `${s.fiscalYear}-03-31` < todayIst
  );
  if (full.length === 0) return null;
  const year = Math.max(...full.map((s) => s.fiscalYear));
  const rows = full.filter((s) => s.fiscalYear === year);
  return rows.find((s) => s.basis === 'RESTATED') ?? rows[0];
}

export function computeValuation(input: ValuationInputs): ReadTimeValuation {
  const cap = num(input.priceCap);
  if (cap === null || cap <= 0) return { marketCapCr: null, peRatio: null };
  const printed = input.printed ?? null;

  let marketCapCr: number | null = null;
  const shares = num(input.sharesPostIssue);
  if (shares !== null && shares > 0) {
    const rupees = shares * cap;
    if (!isBelowIssueSize(rupees, input.issueSize) && agrees(rupees, num(printed?.mcapAtCap), MCAP_TOLERANCE)) {
      marketCapCr = Math.round((rupees / RUPEES_PER_CRORE) * 100) / 100;
    }
  }

  let peRatio: number | null = null;
  // An earnings figure the shared check refuses (e.g. above the issue price) is not used.
  const checked = sanitizeStatementRows(input.statements, { priceCap: cap }).rows;
  const latest = latestFullYear(checked, input.todayIst);
  const eps = num(latest?.epsDiluted);
  const pat = num(latest?.pat);
  if (eps !== null && eps > 0 && !(pat !== null && pat <= 0)) {
    const pe = cap / eps;
    if (pe <= MAX_PE && agrees(pe, num(printed?.peAtCap), PE_TOLERANCE)) {
      peRatio = Math.round(pe * 100) / 100;
    }
  }
  return peRatio === null || !latest ? { marketCapCr, peRatio } : { marketCapCr, peRatio, peFiscalYear: latest.fiscalYear };
}
