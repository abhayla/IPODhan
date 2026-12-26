/**
 * Parser for the exchange ANCHOR_ALLOCATION_REPORT ("Anchor Intimation letter").
 *
 * WHY THIS EXISTS (W-39). `anchor-investors-scraper.ts` used to look for a DRHP.
 * A DRHP cannot contain anchor investors: anchors are allotted on T-1 and the
 * names are published the same day in this letter (NSE "Anchor Allocation
 * Report", BSE "Anchor_Details"). The scraper was therefore structurally
 * incapable of ever returning data, and never did.
 *
 * The letter is filed as a SCAN. `scripts/anchor_report_text.py` rebuilds its
 * table from word coordinates; this module reads those rows. Two consequences
 * shape everything below:
 *
 *  1. Glyph damage. The text layer renders 1 as 7, 5 as s, 8 as B or a, 0 as O,
 *     9 as g, % as "o/o". Digit-shaped damage (1 vs 7) cannot be repaired by
 *     substitution, so nothing here trusts a printed number on its own.
 *  2. Arithmetic is the oracle. Every row satisfies amount = shares x price with
 *     ONE price for the whole allocation, so the price is derived from the rows
 *     and every row is then re-checked against it. A row that cannot be made to
 *     agree is not guessed at - the whole aggregate returns null with a reason.
 */

/** One anchor investor as printed in the letter. */
export interface AnchorReportRow {
  name: string;
  shares: number;
  /** Rupees, not crores - the caller converts. */
  amountRupees: number;
  /** Percentage of the anchor portion, as printed. */
  percentOfAnchorPortion: number;
  /**
   * #437 slice 4: true when `shares` was not printed on this row's own cell
   * at all - the letter's scan left it empty - and was instead DERIVED as
   * the preamble total minus every other row's printed share count. Absent
   * (undefined) for every row whose share count was actually read off the
   * page, which is every row today and the overwhelming majority always.
   * There is no dedicated persisted-row provenance column for this yet
   * (2026-09-16) - the caller (`anchor-investors-scraper.ts`) logs it on the
   * extraction log line instead of silently dropping it.
   */
  derivedFromTotal?: boolean;
}

export interface AnchorReportParse {
  rows: AnchorReportRow[];
  /** Bid price per equity share, derived from the rows (never the printed one). */
  bidPrice: number;
  totalShares: number;
  totalAmountRupees: number;
  /** Share counts that the letter's mutual-fund sub-table repeats. */
  mutualFundShares: number[];
  letterDate: Date | null;

  // ---------------------------------------------------------------- printed
  // The letter's OWN "Total" row and prose, read INDEPENDENTLY of the investor
  // rows. `totalShares`/`totalAmountRupees` above are SUMS of the rows, so
  // comparing the two is a real reconciliation; comparing a sum against itself
  // (which the round-3 gates did) proves nothing. Any of these is null when the
  // scan left it unreadable — a null means "not checkable", never "agrees".
  /** Share count printed on the letter's Total row. */
  printedTotalShares: number | null;
  /** Total allocation in RUPEES printed on the letter's Total row. */
  printedTotalAmountRupees: number | null;
  /** Investor count stated in the letter's prose ("15 anchor investors"). */
  printedCount: number | null;

  // -------------------------------------------------- independent-check flags
  // COMPUTED, not asserted. Both are necessarily true on this branch (either
  // failing returns ok:false, and the failure branch carries the real flags
  // too), but they are computed from the rows rather than written as literals:
  // the persister's corroboration rule reads them, and a rule that reads two
  // constants is a tautology, not a check.
  /** Each row's printed % matched its share of the summed total, and the printed percentages summed to 100. */
  percentageCheckPassed: boolean;
  /** The summed amounts matched summed shares x the derived bid price. */
  sharesTimesPriceCheckPassed: boolean;

  // ------------------------------------------------------------ row errors
  // Round 2 (Hole 1): `rows`/`totalShares`/`totalAmountRupees` above cover
  // only the rows that reconciled - a row skipped for an unreadable amount
  // cell is silently absent from them. A caller (the persister) MUST see
  // that absence to avoid treating an UNDERSTATED sum as a clean total: a
  // partially-read letter must never be persisted as if it were complete.
  /** Investor rows that could not be reconciled to the derived price and were skipped (not published in `rows`). */
  rowErrors: number;
  /** Investor rows actually read into `rows` (== rows.length; carried explicitly so a caller need not recompute it). */
  rowsRead: number;
}

export type AnchorReportResult =
  | { ok: true; value: AnchorReportParse }
  | {
      ok: false;
      reason: string;
      /**
       * The two cross-check results, reported on the FAILURE branch too. They
       * are what the persister's corroboration rule reads, so they must be the
       * real outcomes; a caller (and a test) can see which check actually failed
       * rather than inferring it from the prose reason.
       */
      percentageCheckPassed?: boolean;
      sharesTimesPriceCheckPassed?: boolean;
    };

/** Plausible per-share price band for an Indian IPO, in rupees. */
const MIN_PRICE = 5;
const MAX_PRICE = 50000;
/** How far a mistyped amount may sit from shares x price when the letter's total proves the shares. */
const MISTYPED_AMOUNT_TOLERANCE = 0.005;
/** Percentages must add up to 100 within this many points. */
const PERCENT_SUM_TOLERANCE = 1;
const MIN_ROWS = 2;
/**
 * Share of investor rows allowed to fail the derived-price reconciliation
 * before the WHOLE letter is refused (W-170). Mirrors the Python sidecar's
 * `NAME_QUALITY_FLOOR` (anchor_report_text.py) - a scan corrupts a handful of
 * rows, not the letter's arithmetic; refusing the entire report over one bad
 * cell throws away N-1 rows that read and reconciled cleanly.
 */
export const ROW_ERROR_FLOOR = 0.3;
/** Longest a percentage cell can be before it is prose, not a value. */
const MAX_PERCENT_TEXT = 10;

const MONTHS: Record<string, number> = {
  january: 0,
  february: 1,
  march: 2,
  april: 3,
  may: 4,
  june: 5,
  july: 6,
  august: 7,
  september: 8,
  october: 9,
  november: 10,
  december: 11,
};

/**
 * Repair the glyph damage that is unambiguous inside a NUMERIC cell.
 *
 * Only letters and punctuation that cannot legally appear in a number are
 * mapped, so this can never turn one digit into another - 1 vs 7 damage
 * survives on purpose and is caught by the arithmetic checks instead.
 */
export function normalizeNumeric(cell: string): string {
  return cell
    // A footnote marker is dropped BEFORE anything else: "(1)" would otherwise
    // leave a stray 1 glued to the share count.
    .replace(/\((\d{1,2})\)|\[\d{1,2}\]|[*#]/g, '')
    // A scanned "1" also reads as a lone "r" ("r,59,670", "1.r8.510"); inside a word it is a letter.
    .replace(/(?<![A-Za-z])r(?=[.,\d])/g, '1')
    .replace(/[lLiI|]/g, '1')
    .replace(/[sS]/g, '5')
    .replace(/[bB]/g, '8')
    .replace(/[aA]/g, '8')
    .replace(/[oO\]]/g, '0')
    .replace(/[gG]/g, '9')
    .replace(/[tT]/g, '1')
    .replace(/[^\d.,]/g, '');
}

/** "26.070/a", "3 ,630/o", "6,52o/o", "lOO.OOo/o" -> 26.07, 3.63, 6.52, 100. */
export function parsePercent(cell: string): number | null {
  const marked = cell.replace(/[oO0]\s*\/\s*[oO0aA]|Vo/g, '%');
  if (!marked.includes('%')) return null;
  // #347: a header word the sidecar left in the first data row's cell
  // ("Portion 46.87%", MANIKA) is not part of the value; whole words of three
  // or more letters ahead of it are dropped. Glyph damage never has a space
  // after a run of letters ("lOO.OO"), so it is untouched.
  const digits = marked.slice(0, marked.indexOf('%')).trim().replace(/^(?:[A-Za-z]{3,}\s+)+/, '');
  // A column HEADER also ends in "o/o" ("as a o/o of Anchor Investor Portion"),
  // and a caption normalises to some large nonsense number. A percentage is
  // short and lands in (0, 100] - which is also why the digits are not required
  // to be digits: the scan writes 100.00% as "lOO.OO".
  if (digits.length > MAX_PERCENT_TEXT) return null;
  // Glyph repair turns letters into digits, so the column header "a %" read as 8% and every
  // repeated page header moved the 100% point of the table. A damaged number keeps a digit or
  // its decimal point ("lOO.OO"); a header word keeps neither.
  if (!/[\d.,]/.test(digits)) return null;
  const numeric = normalizeNumeric(digits).replace(/\s/g, '').replace(',', '.');
  // A scan drops the decimal point of a two-decimal percentage ("1176%", "575%", "050%"). The row's
  // share of the portion is checked against this figure afterwards, so a wrong restore is refused.
  const pointLost = /^\d{3,4}$/.test(numeric) && (numeric.startsWith('0') || Number(numeric) > 100);
  const value = pointLost ? Number(numeric) / 100 : Number(numeric);
  if (!Number.isFinite(value) || value <= 0 || value > 100) return null;
  return value;
}

/**
 * Read one numeric cell. Indian grouping is dropped; a trailing separator with
 * exactly two digits behind it is the decimal point, whichever glyph it is - a
 * scan renders "5,00,00,022.00" and "5,00,00,022,00" interchangeably.
 */
export function parseAmount(cell: string): number | null {
  const s = normalizeNumeric(cell);
  if (!/\d/.test(s)) return null;
  const decimal = s.match(/^(.*)[.,](\d{2})$/);
  const head = (decimal ? decimal[1] : s).replace(/[.,]/g, '');
  if (!head) return null;
  const value = Number(decimal ? head + '.' + decimal[2] : head);
  return Number.isFinite(value) ? value : null;
}

/** Digits only, in order - the raw material for splitting a price+amount cell. */
function digitsOf(cell: string): string {
  return normalizeNumeric(cell).replace(/[^\d]/g, '');
}

/**
 * The digit run of an amount cell, with a cut paise digit restored. A narrow amount column wraps
 * the last digit to the next line ("34,54,84,678.0" for .00); without the point's position the last
 * two digits read as paise and every amount is divided by 10 (Social Worth: 42.43 for 424.32 Cr).
 */
function amountDigits(cell: string): string {
  const digits = digitsOf(cell);
  return /\d\.\d$/.test(normalizeNumeric(cell)) ? `${digits}0` : digits;
}

/**
 * Split a cell holding BOTH the bid price and the total amount.
 *
 * The two columns touch on a skewed scan, so the sidecar cannot always separate
 * them. Every split of the digit run is tried and each is scored by the price it
 * implies for the row's share count; the caller keeps the one consistent with
 * the rest of the letter. Returns the admissible (price, amount) pairs.
 *
 * Two amount SHAPES are tried at every split point k (W-132):
 *
 *  - DECIMAL: the mainboard scans print every amount with a literal ".00"
 *    suffix ("3s,9s,69,128.00"), which contributes two extra digit
 *    characters at the very end that are NOT part of the rupee value. The
 *    last two digits of the run are therefore treated as printed paise and
 *    dropped into a fractional part.
 *  - WHOLE: an NSE Emerge (SME) allocation letter prints the total in plain
 *    Indian-grouped rupees with no decimal at all ("3,26,39,000"). Chopping
 *    its last two digits as paise divides the real amount by 100 and no
 *    price in the letter ever reconciles, so the whole remaining digit run
 *    must also be tried as the amount, undivided.
 *
 * A spurious WHOLE-shaped read of a DECIMAL-shaped letter lands ~100x the
 * true price - MAX_PRICE bounds most of it, and where a decoy still slips
 * through, the derived price is a systematic 100x apart from the real one so
 * `modalPrice`'s lower-price tie-break and the row-level tolerance check
 * both still land on the true price (verified against the DEEPA fixture).
 *
 * `k` is a CUT POINT in the digit run, not a count of "price digits" read off
 * as a value - the price is always `amount / shares` (never the leftover
 * digits themselves), so `k` only decides where the amount candidate starts.
 * The loop starts at `k = 0` (W-170): some NSE Emerge letters print the bid
 * price only in prose ("at Rs 83 per share") and the row's own trailing cell
 * holds NOTHING but the amount (Shanti Inorganics: "3,99,72,800" alone, no
 * price digits mixed in) - the correct cut is then "cut nothing off the
 * front", i.e. k = 0. A 2-3 digit price prefix sharing the cell with the
 * amount (Ashutosh Fibre: "92 6,00,57,600") needs a small k too, which the old
 * `k >= 3` floor excluded and silently discarded every one of those rows'
 * only valid split.
 */
export function splitPriceAndAmount(
  cell: string,
  shares: number
): Array<{ price: number; amount: number }> {
  const digits = amountDigits(cell);
  const out: Array<{ price: number; amount: number }> = [];
  for (let k = 0; k <= digits.length - 3; k++) {
    const decimalAmount = Number(digits.slice(k, -2) + '.' + digits.slice(-2));
    const wholeAmount = Number(digits.slice(k));
    for (const amount of [decimalAmount, wholeAmount]) {
      if (!Number.isFinite(amount) || amount <= 0) continue;
      const price = amount / shares;
      if (price >= MIN_PRICE && price <= MAX_PRICE) out.push({ price, amount });
    }
  }
  return out;
}

/**
 * True when two printed numbers differ by at most one character.
 *
 * A percentage is checked against shares/total this way rather than by a numeric
 * tolerance: the only realistic corruption is a single flipped glyph (the letter
 * prints 4.71% as "4.7 7o/o"), and a one-character edit is a far tighter claim
 * than any tolerance wide enough to absorb it.
 */
export function withinOneGlyph(printed: string, expected: string): boolean {
  if (printed === expected) return true;
  if (printed.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < printed.length; i++) {
    if (printed[i] !== expected[i]) diff++;
  }
  return diff <= 1;
}

/**
 * The date the letter was written, read from the FIRST page only.
 *
 * The last page cites the Red Herring Prospectus date, which is weeks earlier -
 * scanning the whole document would silently prefer whichever came first. The
 * separator class allows the column pipe the sidecar emits, because a scan can
 * place the month and the day in different cells of the letterhead.
 */
export function parseLetterDate(firstPage: string): Date | null {
  // A labelled "Date: 16.12.2026" is the letter's own; any month-name date on the page may be the RHP's.
  const numeric = firstPage.match(/\bDate[\s|]*:[\s|]*(\d{1,2})[./-](\d{1,2})[./-](\d{4})/i);
  if (numeric && Number(numeric[2]) >= 1 && Number(numeric[2]) <= 12) {
    return new Date(Date.UTC(Number(numeric[3]), Number(numeric[2]) - 1, Number(numeric[1])));
  }
  // Scans run the words together ("December21,2026").
  const m = firstPage.match(
    /(January|February|March|April|May|June|July|August|September|October|November|December)[\s|]*(\d{1,2})[\s|]*,?[\s|]*(\d{4})/i
  );
  if (!m) return null;
  const month = MONTHS[m[1].toLowerCase()];
  if (month === undefined) return null;
  return new Date(Date.UTC(Number(m[3]), month, Number(m[2])));
}

/**
 * The bid price stated in the letter's own PROSE ("at Rs 83 per share",
 * "Investor allocation price of Rs 127 per Equity Share", "₹83 per
 * Equity Share"), read as a LAST-RESORT fallback (W-170) when the per-row
 * amount/shares derivation (`modalPrice`) cannot agree on one - e.g. every
 * row's trailing cell is scanned/OCR'd too badly for `splitPriceAndAmount` to
 * land a value in range. Never preferred over the row-derived price: the rows
 * are cross-checked against each other and against the total, while a single
 * printed sentence is not corroborated by anything.
 */
export function parsePrintedBidPrice(text: string): number | null {
  const m = text.match(
    /(?:allocation\s+price\s+of|at\s+a\s+price\s+of|at)\s*(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d+)?)\s*(?:\/-)?\s*per\s+(?:equity\s+)?share/i
  );
  if (!m) return null;
  const value = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(value) || value < MIN_PRICE || value > MAX_PRICE) return null;
  return value;
}

interface RawRecord {
  name: string;
  cells: string[];
}

function records(pages: string[]): RawRecord[] {
  const out: RawRecord[] = [];
  for (const page of pages) {
    for (const line of page.split('\n')) {
      if (!line.startsWith('# ')) continue;
      const fields = line.slice(2).split('|').map((f) => f.trim());
      out.push({ name: fields[1] ?? '', cells: fields.slice(2) });
    }
  }
  return out;
}

interface Candidate {
  name: string;
  shares: number;
  percent: number;
  splits: Array<{ price: number; amount: number }>;
  /** The unsplit trailing cell(s), for `amountMatchesPrice` (the prose-price fallback). */
  rawTail: string;
  /**
   * #437 slice 4: this row's share count was not printed at all - the OCR
   * left the cell empty - and was instead DERIVED as the letter's own
   * preamble total minus every other row's printed share count. Carried
   * through to the persisted row's provenance note by the caller (never
   * silently indistinguishable from a printed figure).
   */
  derivedFromTotal?: boolean;
}

/**
 * The letter's own preamble sentence ("Out of the total allocation of
 * 87,76,869 Equity Shares to the Anchor Investors...") - an INDEPENDENT
 * statement of the whole portion, read once per document and used only to
 * derive a single missing row's share count (never to corroborate anything
 * else, and never guessed at when the sentence itself did not print).
 */
export function parsePreambleTotalShares(text: string): number | null {
  const m = text.match(/allocation[\s|]+of[\s|]+([0-9][0-9,\s.]{4,}?)\s*,?\s*(?:equity\s+shares|to\s+anchor)/i);
  if (!m) return null;
  // A scan that lost a digit leaves a number no printer writes ("8,40,00"): refuse it, never read 84,000.
  const printed = m[1].replace(/\s/g, '').replace(/\./g, ',').replace(/,+$/, '');
  if (!/^(\d+|\d{1,2}(,\d{2})*,\d{3}|\d{1,3}(,\d{3})+)$/.test(printed)) return null;
  const digits = printed.replace(/,/g, '');
  if (digits.length < 5) return null;
  const value = Number(digits);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function readRow(rec: RawRecord): Candidate | null {
  const pctAt = rec.cells.findIndex((c) => parsePercent(c) !== null);
  if (pctAt <= 0) return null;
  const percent = parsePercent(rec.cells[pctAt]) as number;
  let shares: number | null = null;
  for (let i = pctAt - 1; i >= 0; i--) {
    // Count the digits the scan actually printed, before any repair: "Shares"
    // normalises to the number 5 and would otherwise pass for a share count.
    const printedDigits = (rec.cells[i].match(/\d/g) || []).length;
    if (printedDigits < 3) continue;
    const v = parseAmount(rec.cells[i]);
    if (v !== null && Number.isInteger(v) && v >= 1000) {
      shares = v;
      break;
    }
  }
  if (shares === null) return null;
  const tail = rec.cells.slice(pctAt + 1).join(' ');
  return { name: rec.name, shares, percent, splits: splitPriceAndAmount(tail, shares), rawTail: tail };
}

/**
 * A row's amount is its shares at the bid price, exact to the unit the letter prints: the paisa, or the
 * rupee when no paise are printed. Any allowance here lets a share count with one wrong digit through.
 */
function amountAgrees(amount: number, shares: number, price: number, unit: 'paise' | 'rupees'): boolean {
  if (!Number.isFinite(amount) || amount <= 0) return false;
  const paiseOff = Math.abs(Math.round(amount * 100) - Math.round(shares * price * 100));
  return paiseOff <= (unit === 'paise' ? 0 : 50);
}

/**
 * Does this row's raw amount cell agree with `shares x price` at a KNOWN,
 * already-trusted price (round 2 / Hole 2)?
 *
 * `splitPriceAndAmount` only reports splits whose IMPLIED price falls in
 * [MIN_PRICE, MAX_PRICE] - it has no known price to check against yet. When
 * the price instead comes from the letter's own prose (`parsePrintedBidPrice`,
 * used only when NO row's cell yields ANY in-range split at all), every row's
 * `splits` array is therefore already empty by construction, and re-filtering
 * an empty array can never accept a row - the prose-price branch would be
 * dead code. This re-runs the same digit-cut search but checks the resulting
 * amount against the KNOWN `shares x price` target directly, with no price
 * bounds of its own to fail.
 */
export function amountMatchesPrice(
  rawTail: string,
  shares: number,
  price: number,
  sharesProven = false
): number | null {
  const digits = amountDigits(rawTail);
  const cuts: Array<[number, number]> = [];
  for (let k = 0; k <= digits.length - 3; k++) {
    cuts.push([Number(digits.slice(k, -2) + '.' + digits.slice(-2)), Number(digits.slice(k))]);
  }
  // Every cut is tried for an exact amount before any near one: an earlier cut can land close.
  for (const [decimalAmount, wholeAmount] of cuts) {
    if (amountAgrees(decimalAmount, shares, price, 'paise')) return decimalAmount;
    if (amountAgrees(wholeAmount, shares, price, 'rupees')) return wholeAmount;
  }
  // Some letters mistype one amount (Adroit). Its share count is then proven by the printed total.
  if (sharesProven) {
    const target = shares * price;
    for (const amount of cuts.flat()) {
      if (amount > 0 && Math.abs(amount - target) / target <= MISTYPED_AMOUNT_TOLERANCE) return amount;
    }
  }
  return null;
}

/**
 * Read the letter's printed "Total" row: its share count and its total amount.
 *
 * The row has no percentage cell of its own in most letters, so `readRow`
 * cannot be reused. Cells run through the SAME confusable map as every other
 * number here (normalizeNumeric via parseAmount), so an OCR-damaged total is
 * still read where it can be read — and left null where it cannot, because a
 * guessed total would defeat the whole point of checking against it.
 *
 * Which cell is which: the share count is a whole number of at least four
 * printed digits; the amount is the largest remaining value that is not the
 * share count. A row that does not yield both leaves both null.
 */
export interface PrintedTotals {
  shares: number | null;
  amountRupees: number | null;
  /** The normalised digit string each value was parsed from, for the readability rule. */
  sharesDigits: string | null;
  amountDigits: string | null;
}

/** Digits only, after confusable normalisation and with separators dropped. */
function digitCountOf(cell: string): number {
  return normalizeNumeric(cell).replace(/[.,]/g, '').length;
}

export function readPrintedTotals(rec: RawRecord | undefined): PrintedTotals {
  const none: PrintedTotals = {
    shares: null,
    amountRupees: null,
    sharesDigits: null,
    amountDigits: null,
  };
  if (!rec) return none;
  const values: Array<{ value: number; digits: string }> = [];
  for (const cell of rec.cells) {
    const printedDigits = (cell.match(/\d/g) || []).length;
    if (printedDigits < 3) continue;
    const v = parseAmount(cell);
    if (v !== null && v > 0) {
      values.push({ value: v, digits: normalizeNumeric(cell).replace(/[.,]/g, '') });
    }
  }
  if (values.length === 0) return none;

  const shareLike = values.filter((c) => Number.isInteger(c.value) && c.value >= 1000);
  const sharesCell =
    shareLike.length > 0
      ? shareLike.reduce((a, b) => (b.value < a.value ? b : a))
      : null;
  const rest = sharesCell === null ? values : values.filter((c) => c !== sharesCell);
  const amountCell =
    rest.length > 0 ? rest.reduce((a, b) => (b.value > a.value ? b : a)) : null;
  return {
    shares: sharesCell ? sharesCell.value : null,
    sharesDigits: sharesCell ? sharesCell.digits : null,
    amountRupees: amountCell ? amountCell.value : null,
    amountDigits: amountCell ? amountCell.digits : null,
  };
}

/**
 * Is a printed total READABLE, or did the scan mangle it beyond use?
 *
 * WHY THIS EXISTS (the false refusal it fixes): Deepa Jewellers' Total row is
 * scanned as "77 9 749" and "1 7 9 653.OO". The cell splitter reads those as
 * 179,653 shares and Rs 779,749 — well-formed numbers that are simply not what
 * the letter says. Comparing them against the correctly summed 7,791,789 shares
 * and Rs 137.91 Cr produced a hard FAIL and refused a report whose rows are
 * demonstrably right (both parser cross-checks passed). A mangled total is
 * MISSING information, not contradicting information, and must not be treated
 * as a contradiction.
 *
 * The rule: a printed total counts as readable only if its parse is plausible —
 *   (a) the digit count of the printed string, after confusable normalisation
 *       and with separators dropped, is within 1 of the summed value's digit
 *       count (a dropped or doubled digit is a mis-read, not a disagreement); AND
 *   (b) the printed value is within a factor of 2 of the summed value.
 * Anything else is treated as null -> `not_checkable`, which the persister
 * already handles by accepting ONLY when both parser cross-checks passed and
 * refusing otherwise.
 *
 * A printed total that IS readable and still disagrees beyond tolerance stays a
 * hard FAIL — that case is the real corroboration this whole mechanism exists
 * for, and loosening it would put the round-3 x === x hole back.
 */
export const PRINTED_DIGIT_SLACK = 1;
export const PRINTED_FACTOR_LIMIT = 2;

export function isPrintedTotalReadable(
  printed: number | null,
  printedDigits: string | null,
  summed: number
): boolean {
  if (printed === null || printedDigits === null) return false;
  if (!Number.isFinite(printed) || printed <= 0 || summed <= 0) return false;
  const summedDigits = Math.round(summed).toString().length;
  if (Math.abs(printedDigits.length - summedDigits) > PRINTED_DIGIT_SLACK) return false;
  const ratio = printed > summed ? printed / summed : summed / printed;
  return ratio <= PRINTED_FACTOR_LIMIT;
}

/**
 * The investor count the letter states in prose ("allocated to 15 anchor
 * investors"). Null when no such sentence survives the scan.
 */
export function readPrintedCount(text: string): number | null {
  const m = text.match(/\b(\d{1,3})\s+anchor\s+investors?\b/i);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0 && n < 1000) return n;
  }
  const m2 = text.match(/\banchor\s+investors?\s*[:\-]?\s*(\d{1,3})\b/i);
  if (m2) {
    const n = Number(m2[1]);
    if (Number.isFinite(n) && n > 0 && n < 1000) return n;
  }
  return null;
}

/**
 * The mode of a set of prices, bucketed to the paise.
 *
 * Ties go to a price the letter itself PRINTS (`printed`: the row price cells
 * and the prose price), then to the lowest. Every row yields two readings of
 * its amount cell - with the last two digits as paise and without - so the
 * true price and a decoy exactly 100x apart tie on every row. Lowest-wins is
 * right for a ".00" letter (the decoy is 100x HIGH) and wrong for a letter
 * printing whole rupees (the decoy is 100x LOW): KANOHAR's "632.00 |
 * 24,37,39,648" rows derived 6.32 and every cross-check still agreed, because
 * shares x 6.32 reproduces the paise-read amount exactly (#409).
 */
function modalPrice(prices: number[], printed: Set<string> = new Set()): number | null {
  const counts = new Map<string, number>();
  for (const p of prices) {
    const key = p.toFixed(2);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const rank = (key: string): number => (printed.has(key) ? 1 : 0);
  let best: string | null = null;
  for (const [key, n] of counts) {
    if (best === null) {
      best = key;
      continue;
    }
    const bestCount = counts.get(best) as number;
    if (n > bestCount) best = key;
    else if (n === bestCount) {
      if (rank(key) > rank(best) || (rank(key) === rank(best) && Number(key) < Number(best))) best = key;
    }
  }
  return best === null ? null : Number(best);
}

/** The price cell a row prints ahead of its amount, when the tail holds both. */
function printedRowPrice(rawTail: string): string | null {
  const tokens = rawTail.trim().split(/\s+/);
  if (tokens.length < 2) return null;
  const v = parseAmount(tokens[0]);
  return v !== null && v >= MIN_PRICE && v <= MAX_PRICE ? v.toFixed(2) : null;
}

/**
 * Is this the letter's "Total" row?
 *
 * Usually its own name cell reads "Total" - but a scan can drop the label
 * entirely and still capture the row's numbers (W-170: Ashutosh Fibre's Total
 * row prints with a BLANK name cell). Missing that row is worse than a missed
 * label: it falls through to `readRow` as if it were a 6th investor, silently
 * doubling every summed total and halving every percentage. A blank-named row
 * whose own percentage cell reads ~100% is caught by that instead - no
 * genuine investor row prints 100% of the anchor portion by itself, only the
 * row that sums every investor does.
 */
function looksLikeTotalRow(rec: RawRecord, noInvestorShapedRowFollows: boolean): boolean {
  if (/^total\b/i.test(rec.name.trim())) return true;
  if (rec.name.trim() !== '') return false;
  // Position guard (round 2 / Hole 3, refined W-170b): a blank-named ~100%
  // row is only trusted as the Total row when no investor-shaped row (has a
  // name, or a genuine share count) follows it anywhere in the letter. A
  // percent-bearing footnote/restated line printed AFTER the real Total
  // (e.g. "% of QIB portion 60.00%") carries neither a name nor a share
  // count, so it no longer disqualifies the real Total from being
  // recognised - only a row that actually looks like another investor
  // record can.
  if (!noInvestorShapedRowFollows) return false;
  const pctCell = rec.cells.find((c) => parsePercent(c) !== null);
  if (pctCell === undefined) return false;
  const value = parsePercent(pctCell) as number;
  return value >= 99 && value <= 100.5;
}

/**
 * #347: index (into `rows`) of the investor row at which the printed
 * percentages first account for the whole anchor portion, when investor rows
 * with percentages FOLLOW it as a corroborated repeat block (the first two of
 * them each repeat a kept row by share count AND name) and the kept rows sum
 * to the letter's printed allocation when it prints one - the signature of a
 * mutual-fund / insurance sub-table. Null otherwise, which leaves the table
 * exactly as it was read.
 *
 * Of the positions within PERCENT_SUM_TOLERANCE of 100 (scanned up to and
 * including the row that overshoots), the closest to 100 wins, the later one on a tie, so
 * a small last row (0.02%) is never cut off by an earlier position that was
 * already "within a point".
 */
export function mainPortionEnd(
  rows: RawRecord[],
  isInvestor: (rec: RawRecord) => boolean,
  preambleTotal: number | null = null
): number | null {
  const pctOf = (rec: RawRecord): number | null => {
    if (!isInvestor(rec)) return null;
    const cell = rec.cells.find((c) => parsePercent(c) !== null);
    return cell === undefined ? null : (parsePercent(cell) as number);
  };
  let sum = 0;
  let at: number | null = null;
  let atGap = Infinity;
  for (let i = 0; i < rows.length; i++) {
    const pct = pctOf(rows[i]);
    if (pct === null) continue;
    sum += pct;
    // Every row's gap is evaluated, the one that oversteps the band included:
    // a letter whose printed percents run a little over 100 (rounding, a
    // damaged glyph) must be able to land its cut on its TRUE last row.
    const gap = Math.abs(sum - 100);
    if (gap <= PERCENT_SUM_TOLERANCE && gap <= atGap) {
      at = i;
      atGap = gap;
    }
    if (sum > 100 + PERCENT_SUM_TOLERANCE) break;
  }
  if (at === null) return null;
  const kept = rows
    .slice(0, at + 1)
    .filter((r) => pctOf(r) !== null)
    .map(readRow);
  const keptRows = kept.filter((c): c is Candidate => c !== null);
  // The kept portion must reconcile to the letter's own total when it prints
  // one: every kept row read, and their shares summing to it exactly.
  if (preambleTotal !== null) {
    if (keptRows.length !== kept.length) return null;
    if (keptRows.reduce((s, c) => s + c.shares, 0) !== preambleTotal) return null;
  }
  // The discarded remainder must be CORROBORATED as a repeat block: its first
  // SUB_TABLE_REPEAT_ROWS readable rows each repeat a kept row by share count
  // AND name. A share count alone is not a repeat - round lots (79,120 on
  // eight KANOHAR rows) recur among genuine investors. Anything less leaves
  // the table exactly as read, and the arithmetic refuses it if it is wrong.
  const beyond = rows
    .slice(at + 1)
    .filter((r) => pctOf(r) !== null)
    .map(readRow)
    .filter((c): c is Candidate => c !== null)
    .slice(0, SUB_TABLE_REPEAT_ROWS);
  if (beyond.length < SUB_TABLE_REPEAT_ROWS) return null;
  const repeats = (c: Candidate): boolean =>
    keptRows.some((k) => k.shares === c.shares && namesShareAWord(k.name, c.name));
  return beyond.every(repeats) ? at : null;
}

/** Rows after the 100% point that must repeat the portion before it is cut. */
const SUB_TABLE_REPEAT_ROWS = 2;
/** Words too common in fund names to identify one. */
const GENERIC_NAME_WORDS = new Set([
  'FUND', 'FUNDS', 'MUTUAL', 'LIMITED', 'TRUST', 'TRUSTEE', 'CAPITAL', 'INDIA', 'EQUITY',
  'SCHEME', 'INSURANCE', 'COMPANY', 'LIFE', 'INVESTMENT', 'INVESTMENTS', 'OPPORTUNITIES',
]);

/**
 * Do two printed names share a distinctive word? The sub-table re-wraps a
 * name ("MUTUAL FUND A/C ICICI PRUDENTIAL HOUSING" in the main table,
 * "FUND A/C ICICI PRUDENTIAL HOUSING OPPORTUNITIES" in VARMORA's mutual-fund
 * table), so exact equality is too strict; one shared word of four or more
 * letters that is not generic fund vocabulary identifies the same investor.
 */
export function namesShareAWord(a: string, b: string): boolean {
  const words = (s: string): Set<string> =>
    new Set(
      s
        .toUpperCase()
        .split(/[^A-Z0-9]+/)
        .filter((w) => w.length >= 4 && !GENERIC_NAME_WORDS.has(w))
    );
  // The same name, word for word, needs no distinctive word: "ITI MID CAP FUND" has none.
  const whole = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (whole(a) !== '' && whole(a) === whole(b)) return true;
  const wa = words(a);
  for (const w of words(b)) if (wa.has(w)) return true;
  return false;
}

/**
 * Parse the sidecar's page texts into the letter's allocation table.
 *
 * The main table ends at the row the letter labels "Total"; everything after it
 * (the mutual-fund sub-table, the SEBI boilerplate) is read separately, so the
 * sub-table's repeat of three investors can never be counted twice.
 */
export function parseAnchorReport(pages: string[]): AnchorReportResult {
  const fullText = pages.join('\n');
  const all = records(pages);
  const percentBearingIndices = all
    .map((r, i) => (r.cells.some((c) => parsePercent(c) !== null) ? i : -1))
    .filter((i) => i !== -1);
  // A row is "investor-shaped" when it carries a name or a genuine share
  // count - a blank-named ~100% row (the Total itself) is deliberately
  // excluded so the Total can never disqualify itself, and a footnote/
  // restated line with neither a name nor a share count never counts either
  // (W-170b: such a line printed after the real Total wrongly demoted it).
  const looksInvestorShaped = (rec: RawRecord): boolean => {
    if (rec.name.trim() !== '') return true;
    if (looksLikeTotalRow(rec, true)) return false;
    return readRow(rec) !== null;
  };
  const lastInvestorPercentIdx = percentBearingIndices.reduce(
    (acc, i) => (looksInvestorShaped(all[i]) ? i : acc),
    -1
  );
  // Round 3 (W-170c): a letter can print MORE THAN ONE row that
  // `looksLikeTotalRow` accepts after the last investor row - e.g. a
  // blank-named category subtotal ("Mutual Funds" sub-block, no share count
  // readable) at ~100% BEFORE the real Total. Taking the first such
  // candidate truncates `main` early, drops the real investors between the
  // two rows, and misclassifies the real Total + those rows as `after`.
  // Disambiguate by which candidate's printed totals actually corroborate
  // the SUM of the investor rows that precede it - reusing
  // `isPrintedTotalReadable`, the same digit-slack/ratio check already used
  // to corroborate the chosen Total row below, so no new threshold is
  // introduced. Prefer the LAST candidate that corroborates (the one
  // closest to covering every investor row); if none corroborates, keep
  // today's behaviour (first candidate) so existing fixtures stay
  // byte-identical.
  const totalCandidates = all
    .map((r, i) => (looksLikeTotalRow(r, i > lastInvestorPercentIdx) ? i : -1))
    .filter((i) => i !== -1);
  let totalAt = totalCandidates.length > 0 ? totalCandidates[0] : -1;
  if (totalCandidates.length > 1) {
    let corroboratedAt: number | null = null;
    for (const idx of totalCandidates) {
      // W-170c: exclude every row that looks like a Total/subtotal row (any
      // blank-named ~100% row, not just the ones already promoted into
      // `totalCandidates` by position) - a category sub-block's own
      // blank-named subtotal carries a real, readable share count via
      // `readRow` and would otherwise be double-counted into the investor
      // sum, inflating it past `PRINTED_FACTOR_LIMIT` and wrongly rejecting
      // the real Total's corroboration.
      const investorSharesSoFar = all
        .slice(0, idx)
        .filter((r) => !looksLikeTotalRow(r, true))
        .map(readRow)
        .filter((c): c is Candidate => c !== null)
        .reduce((s, c) => s + c.shares, 0);
      if (investorSharesSoFar <= 0) continue;
      const printed = readPrintedTotals(all[idx]);
      if (isPrintedTotalReadable(printed.shares, printed.sharesDigits, investorSharesSoFar)) {
        corroboratedAt = idx;
      }
      // A total that equals the rows above it to the share IS their total; a later sub-table
      // total can still fall inside the loose readability window (Lalbaba: 58.1L under 68.7L).
      if (printed.shares === investorSharesSoFar) {
        corroboratedAt = idx;
        break;
      }
    }
    if (corroboratedAt !== null) totalAt = corroboratedAt;
  }
  // A category sub-block's own blank-named ~100% subtotal (e.g. a "Mutual
  // Funds" or "FII" running total) can carry a real, readable share count of
  // its own - excluded from `main` here for the same reason it is excluded
  // from `investorSharesSoFar` above: it is not an investor row, and left in
  // would silently become an extra "investor" whose amount cell (usually
  // blank/unparseable against `price`) then gets treated as a corrupted row
  // rather than what it actually is - a subtotal artifact.
  let mainIdx = (totalAt === -1 ? all : all.slice(0, totalAt))
    .map((_, i) => i)
    .filter((i) => !looksLikeTotalRow(all[i], true));
  let afterStart = totalAt === -1 ? all.length : totalAt + 1;
  let printedTotalAt = totalAt;
  // #347: the anchor portion ends where its investor rows' printed
  // percentages reach 100. A letter whose main-table Total is blank-named
  // (TEMPSENS) or not printed at all (VARMORA) and is followed by the
  // mutual-fund / insurance sub-tables that REPEAT those investors had no
  // recognised end, so the repeats were read as more investors and every
  // row's share of the portion came out wrong ("ARANDA prints 8.55% but holds
  // 5.43%"). Everything after that point is sub-table, and its own Total (if
  // one is printed before the next investor row) is the letter's Total.
  const portionEnd = mainPortionEnd(
    mainIdx.map((i) => all[i]),
    looksInvestorShaped,
    parsePreambleTotalShares(fullText)
  );
  if (portionEnd !== null) {
    const lastIdx = mainIdx[portionEnd];
    const nextInvestorIdx =
      mainIdx.slice(portionEnd + 1).find((i) => looksInvestorShaped(all[i])) ?? all.length;
    const totalOffset = all
      .slice(lastIdx + 1, nextInvestorIdx)
      .findIndex((r) => looksLikeTotalRow(r, true));
    printedTotalAt = totalOffset === -1 ? -1 : lastIdx + 1 + totalOffset;
    mainIdx = mainIdx.slice(0, portionEnd + 1);
    afterStart = printedTotalAt === -1 ? lastIdx + 1 : printedTotalAt + 1;
  }
  const main = mainIdx.map((i) => all[i]);
  const after = all.slice(afterStart);

  // #437 slice 4: a row whose share cell the OCR left EMPTY (never a garbled
  // digit run - that is slice 2/3's territory) is invisible to `readRow`
  // (it needs a >=3-digit numeric cell before the percent cell) and so never
  // becomes a candidate at all - unlike a row whose AMOUNT cell fails later,
  // it never even reaches the row-error accounting. Derive it here, once,
  // from the letter's OWN preamble total minus every other row's printed
  // share count - never from that row's own amount cell, which the letter's
  // scan can equally have damaged (LCC row 7's amount cell reads
  // "1,99,99,736.00" but divides unevenly by the derived price, so it is not
  // a safe source either).
  const readCandidates = main.map(readRow);
  // A row missing its PERCENT cell (a different, undocumented residual seen
  // on LCC - EDELWEISS and one NECTA BLOOM row) also fails `readRow` (which
  // needs a percent cell to anchor its backward scan), so it is invisible
  // to a plain `main.map(readRow)` the same way a missing-SHARE row is.
  // That row's shares are still printed and readable, though - `readRow`
  // just has no percent anchor - so the "sum of every OTHER row's shares"
  // below must include it too, via the same backward-scan rule anchored at
  // the row's last cell instead of a percent cell. Fixing the percent-
  // missing refusal itself is a SEPARATE defect, out of this slice's Class
  // (a MISSING SHARE cell) - this only stops that separate defect from
  // silently corrupting THIS slice's derived total.
  const sharesOnly = (rec: RawRecord): number | null => {
    // Shares is always the FIRST value cell in the printed layout (name |
    // shares | % | price | amount) - forward, not backward, unlike
    // `readRow`'s percent-anchored backward scan. A backward scan from the
    // row's last cell would land on the AMOUNT cell instead (also a large
    // integer, and further from the name than shares is).
    for (let i = 0; i < rec.cells.length; i++) {
      if (rec.cells[i].includes('%')) continue; // never a percent cell
      const printedDigits = (rec.cells[i].match(/\d/g) || []).length;
      if (printedDigits < 3) continue;
      const v = parseAmount(rec.cells[i]);
      if (v !== null && Number.isInteger(v) && v >= 1000) return v;
    }
    return null;
  };
  // A blank-named line with no percent cell and no readable row (the OCR's
  // own stray artifact - e.g. a duplicated fragment of another row's amount
  // cell rendered as its own line) is not an investor row at all and must
  // never be summed into "every other row's shares" - `looksInvestorShaped`
  // is the same test the rest of this function already uses to draw that
  // line (name present, OR `readRow` finds a real percent-anchored row).
  const investorShapedMain = main.filter(looksInvestorShaped);
  const emptyShareRows = investorShapedMain.filter((rec) => {
    if (readRow(rec) !== null) return false; // has a shares cell (readRow found one)
    const pctAt = rec.cells.findIndex((c) => parsePercent(c) !== null);
    if (pctAt <= 0) return false; // no percent cell either - the OTHER residual, not this slice's
    // Confirm the row is missing a shares cell specifically (blank/whitespace
    // before the percent), not merely a row `readRow` rejected for some other
    // reason - a garbled-but-present digit run is slice 2/3's concern, not
    // this one.
    for (let i2 = pctAt - 1; i2 >= 0; i2--) {
      if (rec.cells[i2].trim() !== '') return false;
    }
    return true;
  });
  const otherShareTotals = investorShapedMain
    .filter((rec) => !emptyShareRows.includes(rec))
    .map(sharesOnly)
    .filter((v): v is number => v !== null);
  const preambleTotal = parsePreambleTotalShares(fullText);
  if (emptyShareRows.length === 1 && preambleTotal !== null) {
    const otherShares = otherShareTotals.reduce((s, v) => s + v, 0);
    const derivedShares = preambleTotal - otherShares;
    const rec = emptyShareRows[0];
    const pctAt = rec.cells.findIndex((c) => parsePercent(c) !== null);
    const percent = parsePercent(rec.cells[pctAt]) as number;
    const tail = rec.cells.slice(pctAt + 1).join(' ');
    // Never derive a non-positive share count, and never derive one whose
    // own amount cell (when readable) disagrees with shares x price by more
    // than a rupee - the derivation is a last resort, not a licence to
    // overrule a cell that DOES read.
    if (derivedShares > 0) {
      const idx = main.indexOf(rec);
      if (idx !== -1) {
        readCandidates[idx] = {
          name: rec.name,
          shares: derivedShares,
          percent,
          splits: splitPriceAndAmount(tail, derivedShares),
          rawTail: tail,
          derivedFromTotal: true,
        };
      }
    }
  }

  const candidates = readCandidates.filter((c): c is Candidate => c !== null);
  if (candidates.length < MIN_ROWS) {
    return {
      ok: false,
      // Distinct from the post-reconciliation message below (#437): THIS one
      // means the page text never yielded a readable row at all - the table
      // was not rebuilt, or was rebuilt into prose. That is an EXTRACTION
      // failure and the fix lives in the sidecar. The other one means rows
      // were read and then failed the arithmetic, which is CELL damage.
      // Both keep the words "investor rows" so #703's classifier, which
      // matches /only \d+ investor rows?/, still groups them.
      reason: `only ${candidates.length} investor rows could be read from the anchor report (candidate stage)`,
    };
  }

  // Prefer the price every row's own arithmetic agrees on - it is corroborated
  // by N independent rows and by the total. Only when NO row's amount cell
  // yields a derivable price at all does the letter's own prose statement of
  // the price step in (W-170) - never the other way around, because the prose
  // is a single uncorroborated sentence.
  const prosePrice = parsePrintedBidPrice(fullText);
  const printedPrices = new Set<string>(
    candidates.map((c) => printedRowPrice(c.rawTail)).filter((p): p is string => p !== null)
  );
  if (prosePrice !== null) printedPrices.add(prosePrice.toFixed(2));
  const rowDerivedPrice = modalPrice(
    // One vote per row per price: two cuts of the same row's digits can imply the same decoy
    // price, which then outvoted the price all the rows agree on (Aditya Creative: 32.71 for 106).
    candidates.reduce<number[]>(
      (acc, c) => acc.concat([...new Map(c.splits.map((s) => [s.price.toFixed(2), s.price])).values()]),
      []
    ),
    printedPrices
  );
  const price = rowDerivedPrice ?? prosePrice;
  if (price === null) {
    return { ok: false, reason: 'no bid price could be derived from the investor rows' };
  }

  // Every row must have an amount that agrees with that price. Round 2 (Hole
  // 2): this ALWAYS goes through `amountMatchesPrice` against the now-known
  // `price`, regardless of whether it came from the rows or from the prose -
  // re-filtering `c.splits` (bound-gated against [MIN_PRICE, MAX_PRICE] with
  // no known price yet) is only ever non-empty when the row's own arithmetic
  // ALREADY agrees with `price` within [MIN_PRICE, MAX_PRICE], which is
  // exactly what `amountMatchesPrice` also re-derives directly from the raw
  // cell - so using the one function unconditionally means the prose-price
  // fallback is exercised by the SAME code path as the row-derived price,
  // never a dead branch that can't actually accept a row.
  //
  // A row whose amount cannot be made to agree (scan/OCR damage on that one
  // cell) is a ROW error, not a letter-wide failure - it is skipped and
  // counted, and only refuses the whole letter once skipped rows cross
  // ROW_ERROR_FLOOR (mirrors the sidecar's NAME_QUALITY_FLOOR: a few
  // corrupted cells do not make the rest of the letter unusable).
  const rows: AnchorReportRow[] = [];
  let rowErrors = 0;
  let rowErrorReason: string | null = null;
  // The percent CELL of a skipped row is read independently of its amount
  // cell and is not itself in question - only the amount failed to
  // reconcile. Kept for the percentage cross-checks below, which otherwise
  // see a portion "missing" its skipped members and fail for a reason that
  // has nothing to do with a real percentage mismatch.
  let skippedPercentSum = 0;
  // Do the letter's own totals prove every share count? A count derived FROM a total proves nothing.
  const sharesSum = candidates.reduce((s, c) => s + c.shares, 0);
  const sharesProven =
    !candidates.some((c) => c.derivedFromTotal) &&
    (sharesSum === parsePreambleTotalShares(fullText) ||
      sharesSum === readPrintedTotals(printedTotalAt === -1 ? undefined : all[printedTotalAt]).shares);
  for (const c of candidates) {
    const amount = amountMatchesPrice(c.rawTail, c.shares, price, sharesProven);
    if (amount === null) {
      rowErrors++;
      skippedPercentSum += c.percent;
      rowErrorReason ??= `row "${c.name || c.shares}" has no amount consistent with the derived bid price ${price}`;
      continue;
    }
    rows.push({
      name: c.name,
      shares: c.shares,
      amountRupees: amount,
      percentOfAnchorPortion: c.percent,
      ...(c.derivedFromTotal ? { derivedFromTotal: true } : {}),
    });
  }
  // Round 2 (Hole 1): `>=` - exactly the floor's own share of bad rows also
  // refuses (a 30%-bad letter is not "under" a 30% floor).
  if (rowErrors / candidates.length >= ROW_ERROR_FLOOR) {
    return {
      ok: false,
      reason: `${rowErrors} of ${candidates.length} investor rows disagreed with the derived bid price ${price}, at or over the ${Math.round(ROW_ERROR_FLOOR * 100)}% floor - first: ${rowErrorReason}`,
    };
  }
  if (rows.length < MIN_ROWS) {
    return {
      ok: false,
      reason: `only ${rows.length} investor rows survived reconciliation of the anchor report (${rowErrors} failed)`,
    };
  }

  const totalShares = rows.reduce((s, r) => s + r.shares, 0);
  const totalAmountRupees = rows.reduce((s, r) => s + r.amountRupees, 0);
  // Denominator for the per-row percentage check, below. A skipped row's
  // SHARE count is still reliable (only its amount cell failed to
  // reconcile), and the letter's printed percentages are of the FULL anchor
  // portion including that row - so the portion a kept row's percent is
  // checked against must include the skipped rows' shares too, or every kept
  // row's percentage looks inflated by exactly the skipped share.
  const totalSharesInPortion = candidates.reduce((s, c) => s + c.shares, 0);

  // The totals are cross-checked against the printed percentages, which are an
  // INDEPENDENT statement of each row's share of the anchor portion: had a share
  // count been misread, the percentages would not land on the total it produces.
  // Both cross-checks are COMPUTED, and their real results are returned on the
  // failure branch as well as the success one. They used to be written into the
  // result as the literals `true`/`true`, which made the persister's
  // `corroborated` test a tautology: it asked "did both checks pass?" of two
  // constants that could only say yes. Behaviour is unchanged — either failure
  // still returns ok:false — but the flags now report what actually happened,
  // so a test can drive a real false through the parser.
  let percentageCheckPassed = true;
  let percentageReason: string | null = null;
  for (const row of rows) {
    const expected = ((row.shares / totalSharesInPortion) * 100).toFixed(2);
    const printed = row.percentOfAnchorPortion.toFixed(2);
    if (!withinOneGlyph(printed, expected)) {
      percentageCheckPassed = false;
      percentageReason = `row "${row.name || row.shares}" prints ${printed}% but holds ${expected}% of the anchor portion`;
      break;
    }
  }
  const percentSum = rows.reduce((s, r) => s + r.percentOfAnchorPortion, 0) + skippedPercentSum;
  if (percentageCheckPassed && Math.abs(percentSum - 100) > PERCENT_SUM_TOLERANCE) {
    percentageCheckPassed = false;
    percentageReason = `investor percentages add up to ${percentSum.toFixed(2)}%, not 100%`;
  }

  const implied = totalShares * price;
  const sharesTimesPriceCheckPassed =
    Math.abs(totalAmountRupees - implied) / implied <= MISTYPED_AMOUNT_TOLERANCE;

  if (!percentageCheckPassed) {
    return {
      ok: false,
      reason: percentageReason as string,
      percentageCheckPassed,
      sharesTimesPriceCheckPassed,
    };
  }
  if (!sharesTimesPriceCheckPassed) {
    return {
      ok: false,
      reason: 'the investor amounts do not add up to the total allocation',
      percentageCheckPassed,
      sharesTimesPriceCheckPassed,
    };
  }

  // The sub-table repeats the mutual-fund allottees. Every share count it lists
  // must be one from the main table, or one of the two has been mis-read.
  const mutualFundShares: number[] = [];
  for (const rec of after) {
    const parsed = readRow(rec);
    if (!parsed) continue;
    if (!rows.some((r) => r.shares === parsed.shares)) break;
    mutualFundShares.push(parsed.shares);
  }

  const printed = readPrintedTotals(printedTotalAt === -1 ? undefined : all[printedTotalAt]);
  // A total the scan mangled is MISSING, not contradicting — see
  // isPrintedTotalReadable. Null here becomes `not_checkable` downstream.
  const printedShares = isPrintedTotalReadable(printed.shares, printed.sharesDigits, totalShares)
    ? printed.shares
    : null;
  const printedAmount = isPrintedTotalReadable(
    printed.amountRupees,
    printed.amountDigits,
    totalAmountRupees
  )
    ? printed.amountRupees
    : null;

  return {
    ok: true,
    value: {
      rows,
      bidPrice: price,
      totalShares,
      totalAmountRupees,
      mutualFundShares,
      letterDate: parseLetterDate(fullText),
      printedTotalShares: printedShares,
      printedTotalAmountRupees: printedAmount,
      printedCount: readPrintedCount(fullText),
      percentageCheckPassed,
      sharesTimesPriceCheckPassed,
      rowErrors,
      rowsRead: rows.length,
    },
  };
}
