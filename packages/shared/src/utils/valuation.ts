import { sanitizeStatementRows } from './financial-sanity';

/**
 * Market cap and P/E, worked out when a page or API is read and never stored (D51, OD-284).
 *
 * Market cap = shares after the issue x upper price. P/E = upper price / diluted EPS of the latest
 * full fiscal year. The figure the offer document prints is a cross-check: a mismatch shows blank.
 *
 * OD-297, from the same year's row: EPS after the issue = profit / shares after the issue, P/E after
 * the issue = upper price / that EPS, price to book = price / net asset value per share. A price band
 * gives a range where the figure depends on the price alone. An input that cannot be checked is blank.
 */
export interface ValuationStatement {
  fiscalYear: number;
  basis: string;
  periodEnd?: string | null;
  epsDiluted: string | number | null;
  pat: string | number | null;
  netWorth?: string | number | null;
  /** Rupees per share. */
  nav?: string | number | null;
  /** The unit `pat` and `netWorth` are printed in. */
  unit?: string | null;
  isConsolidated?: boolean | null;
  ronw?: string | number | null;
}

/** One document row's printed P/E, with the prices it was worked at. */
export interface PrintedPeRow {
  pricingEvent?: string;
  priceCap?: string | number | null;
  priceFloor?: string | number | null;
  peAtCap?: string | number | null;
  peAtFloor?: string | number | null;
}

export interface PrintedValuation {
  pricingEvent?: string;
  priceFloor?: string | number | null;
  /** Every row that may print the P/E, newest document first; absent: this row alone. */
  peRows?: readonly PrintedPeRow[];
  priceCap: string | number | null;
  /** Rupees (ipo_valuation.mcap_at_cap). */
  mcapAtCap: string | number | null;
  peAtCap: string | number | null;
  peAtFloor?: string | number | null;
}

export interface ValuationInputs {
  priceCap: number | string | null | undefined;
  priceFloor?: number | string | null;
  sharesPreIssue?: number | null;
  /** An after-issue EPS a document prints: a cross-check, like `printed`. */
  printedPostEps?: number | string | null;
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
  /** The statement basis of that year's earnings. */
  peBasis?: string;
  /** P/E at the bottom of the band; absent for a single price. */
  peRatioFloor?: number;
  /** OD-392: `peRatio` is the figure the offer document prints, not our division. */
  pePrinted?: true;
  /** The floor P/E the same document row prints, when it agrees with ours. */
  printedPeFloor?: number;
  /** The document that printed `peRatio`. */
  printedPeFrom?: string;
  epsAfterIssue?: number;
  /** At the upper price. */
  peAfterIssue?: number;
  earningsYear?: number;
  earningsBasis?: string;
  priceToBook?: number;
  priceToBookFloor?: number;
  bookYear?: number;
  bookBasis?: string;
}

// Printed figures are rounded: market cap to two decimals of a million, P/E to two decimals.
const MCAP_TOLERANCE = 0.005;
const PE_TOLERANCE = 0.01;
const MAX_PE = 1000;
// A diluted EPS is printed to two decimals: under ₹1 that rounding alone moves the P/E by half a percent or more.
const MIN_EPS_FOR_PE = 1;
// Below this an after-issue P/E means the profit was read in the wrong unit, not a cheap issue.
const MIN_PE = 2;
const PRINTED_EPS_TOLERANCE = 0.05;
// Shares added by the issue can only lower EPS; far below the diluted figure the two do not belong together.
const EPS_VS_DILUTED = { min: 0.2, max: 1.02 };
// How closely the printed return on net worth must equal profit / net worth to show the profit is the owners'.
const RONW_FIT = 0.01;
// Net worth / book value per share must come to the company's share count before the issue.
const BOOK_SHARES_FIT = { min: 0.8, max: 1.25 };
const RUPEES_PER_CRORE = 10_000_000;
export const RUPEES_PER_UNIT: Record<string, number> = { LAKH: 100_000, MILLION: 1_000_000, CRORE: RUPEES_PER_CRORE };

export function num(v: string | number | null | undefined): number | null {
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

// A figure worked at another price is not this band's P/E. Only the advert may omit its price:
// a prospectus row can hold a draft's figure.
const atThisPrice = (row: PrintedPeRow, price: number): boolean =>
  num(row.priceCap) === price || (row.pricingEvent === 'PRICE_BAND_AD' && num(row.priceCap) === null);

const round2 = (n: number): number => Math.round(n * 100) / 100;

const basisOf = (row: ValuationStatement): string => {
  const scope = row.isConsolidated === true ? ' consolidated' : row.isConsolidated === false ? ' standalone' : '';
  return `${row.basis.toLowerCase()}${row.basis === 'STANDALONE' ? '' : scope}`;
};

function rupeesIn(row: ValuationStatement, value: string | number | null | undefined): number | null {
  const n = num(value);
  const per = RUPEES_PER_UNIT[(row.unit ?? '').toUpperCase()];
  return n === null || per === undefined ? null : n * per;
}

/**
 * A consolidated profit can include the minority share of subsidiaries, which no shareholder of the
 * issuer earns. With no diluted EPS to compare, the printed return on net worth must come from it.
 */
function isOwnersProfit(row: ValuationStatement, pat: number): boolean {
  // Only a row known to be the parent's alone has no minority share; unknown is treated as consolidated.
  if (row.isConsolidated === false || row.basis === 'STANDALONE') return true;
  const netWorth = rupeesIn(row, row.netWorth);
  const ronw = num(row.ronw);
  return netWorth !== null && netWorth > 0 && ronw !== null && ronw > 0 && Math.abs((pat / netWorth) * 100 / ronw - 1) <= RONW_FIT;
}

/** EPS on the shares after the issue. `shares` has already passed the market cap checks. */
function epsAfter(row: ValuationStatement, shares: number, cap: number, input: ValuationInputs): number | null {
  const pat = rupeesIn(row, row.pat);
  const pre = num(input.sharesPreIssue);
  if (pat === null || pat <= 0 || (pre !== null && shares < pre)) return null;
  const eps = pat / shares;
  const pe = cap / eps;
  if (pe < MIN_PE || pe > MAX_PE) return null;
  // The stored figure, not the checked one: a refused diluted EPS is a contradiction, not an absent one.
  const diluted = num(input.statements.find((s) => s.fiscalYear === row.fiscalYear && s.basis === row.basis)?.epsDiluted);
  if (diluted !== null && (diluted <= 0 || eps > diluted * EPS_VS_DILUTED.max || eps < diluted * EPS_VS_DILUTED.min)) return null;
  // Also with a diluted EPS stored: a large issue pulls a total profit's EPS under it (R-group14 B1).
  if (!isOwnersProfit(row, pat)) return null;
  return agrees(eps, num(input.printedPostEps), PRINTED_EPS_TOLERANCE) ? eps : null;
}

function bookValue(row: ValuationStatement, input: ValuationInputs): number | null {
  const nav = num(row.nav);
  const netWorth = rupeesIn(row, row.netWorth);
  const pre = num(input.sharesPreIssue);
  const pat = num(row.pat);
  if (nav === null || nav <= 0 || netWorth === null || pre === null || pre <= 0 || (pat !== null && pat <= 0)) return null;
  const fit = pre / (netWorth / nav);
  return fit >= BOOK_SHARES_FIT.min && fit <= BOOK_SHARES_FIT.max ? nav : null;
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

  const out: ReadTimeValuation = { marketCapCr, peRatio: null };
  // An earnings figure the shared check refuses (e.g. above the issue price) is not used.
  const checked = sanitizeStatementRows(input.statements, { priceCap: cap }).rows;
  const latest = latestFullYear(checked, input.todayIst);
  if (!latest) return out;
  const floorPrice = num(input.priceFloor);
  const floor = floorPrice !== null && floorPrice > 0 && floorPrice < cap ? floorPrice : null;

  const eps = num(latest.epsDiluted);
  const pat = num(latest.pat);
  if (eps !== null && eps >= MIN_EPS_FOR_PE && !(pat !== null && pat <= 0)) {
    const pe = cap / eps;
    // The first row with a P/E still cross-checks ours; only a row at this price supplies the figure.
    if (agrees(pe, num(printed?.peAtCap), PE_TOLERANCE)) {
      const row = (printed?.peRows ?? (printed ? [printed] : [])).find((r) => num(r.peAtCap) !== null && atThisPrice(r, cap));
      // OD-392: the document divides by the unrounded EPS, so its figure beats ours when they agree.
      const printedPe = row && agrees(pe, num(row.peAtCap), PE_TOLERANCE) ? num(row.peAtCap) : null;
      const served = printedPe ?? round2(pe);
      if (pe <= MAX_PE && served <= MAX_PE) {
        out.peRatio = served;
        if (printedPe !== null) {
          out.pePrinted = true;
          if (row?.pricingEvent) out.printedPeFrom = row.pricingEvent;
        }
        out.peFiscalYear = latest.fiscalYear;
        out.peBasis = basisOf(latest);
        const otherFloor = num(row?.priceFloor) !== null && num(row?.priceFloor) !== floor;
        const printedFloor = printedPe === null || otherFloor ? null : num(row?.peAtFloor);
        if (floor !== null && agrees(floor / eps, printedFloor, PE_TOLERANCE)) {
          out.peRatioFloor = printedFloor ?? round2(floor / eps);
          if (printedFloor !== null) out.printedPeFloor = printedFloor;
        }
      }
    }
  }

  const after = marketCapCr !== null && shares !== null ? epsAfter(latest, shares, cap, input) : null;
  if (after !== null) {
    out.epsAfterIssue = round2(after);
    // Keyed on the stored diluted EPS, as the P/E above; with none stored the profit-based figure stands.
    const diluted = num(input.statements.find((s) => s.fiscalYear === latest.fiscalYear && s.basis === latest.basis)?.epsDiluted);
    if (diluted === null || diluted >= MIN_EPS_FOR_PE) out.peAfterIssue = round2(cap / after);
    out.earningsYear = latest.fiscalYear;
    out.earningsBasis = basisOf(latest);
  }

  const nav = bookValue(latest, input);
  if (nav !== null) {
    out.priceToBook = round2(cap / nav);
    if (floor !== null) out.priceToBookFloor = round2(floor / nav);
    out.bookYear = latest.fiscalYear;
    out.bookBasis = basisOf(latest);
  }
  return out;
}

const PE_MISREAD_FACTOR = 5;

/**
 * OD-331: where no P/E can be worked out from a diluted EPS, the one a filing or the price band advert prints at the
 * upper price. Never a peer's or an industry's figure, and never Chittorgarh's: it divides the year's profit by
 * today's share count, so it can differ from the printed one (Vishwas 11.90 against 11.39).
 */
export type PagePeSource = 'PRICE_BAND_AD' | 'PROSPECTUS';

export interface PagePeInputs {
  /** `computeValuation`'s P/E: when it exists it is the one shown, and this returns nothing. */
  computedPe: number | null;
  priceCap: number | string | null | undefined;
  /** As stored, before any display gate: a diluted EPS that exists but is refused is not an absent one. */
  statements: readonly (ValuationStatement & { epsBasic?: string | number | null })[];
  printed: readonly {
    pricingEvent: string;
    priceCap?: string | number | null;
    peAtCap?: string | number | null;
    peNotAscertainableReason?: string | null;
  }[];
  /** Chittorgarh's figure: never shown, only a check that a printed one was not misread. */
  backup: {
    pe: string | number | null | undefined;
    fiscalYear: number | null | undefined;
    /** The upper price the backup was proven at. */
    priceCap: string | number | null | undefined;
  } | null;
  todayIst: string;
}

export interface PagePe {
  peRatio: number;
  source: PagePeSource;
}

export function printedOrBackupPe(input: PagePeInputs): PagePe | null {
  const cap = num(input.priceCap);
  if (input.computedPe !== null || cap === null || cap <= 0) return null;
  const latest = latestFullYear(input.statements, input.todayIst);
  const lossOrEps = latest
    ? input.statements
        .filter((s) => s.fiscalYear === latest.fiscalYear)
        .some((s) => {
          const pat = num(s.pat);
          const basic = num(s.epsBasic);
          return num(s.epsDiluted) !== null || (pat !== null && pat <= 0) || (basic !== null && basic <= 0);
        })
    : false;
  if (lossOrEps || input.printed.some((v) => v.peNotAscertainableReason)) return null;

  const usable = (pe: number | null): pe is number => pe !== null && pe > 0 && pe <= MAX_PE;
  const pe = num(input.backup?.pe);
  const year = input.backup?.fiscalYear;
  const witness = usable(pe) && year && !(latest && latest.fiscalYear > year) && num(input.backup?.priceCap) === cap ? pe : null;

  const printed = ['PROSPECTUS', 'PRICE_BAND_AD'].flatMap((event) =>
    input.printed
      .filter((v) => v.pricingEvent === event && usable(num(v.peAtCap)))
      // A figure worked at another price is not this band's P/E.
      // Only the advert may omit its price: a prospectus row can hold a draft's figure.
      .filter((v) => num(v.priceCap) === cap || (event === 'PRICE_BAND_AD' && num(v.priceCap) === null))
  );
  if (printed.length === 0) return null;
  const printedPe = num(printed[0].peAtCap)!;
  if (printed.some((v) => Math.abs(num(v.peAtCap)! / printedPe - 1) > PE_TOLERANCE)) return null;
  // Far from Chittorgarh's, one of the two is misread (a lost or split digit): the basis is unclear.
  if (witness !== null && Math.max(printedPe / witness, witness / printedPe) >= PE_MISREAD_FACTOR) return null;
  return { peRatio: printedPe, source: printed[0].pricingEvent as PagePeSource };
}
