/**
 * The rules of the manual correction workflow (row E-price-band-face-value-maruti): which fields a person may
 * correct without server access, what proof is needed, and when a new value is impossible. Pure; the write is the
 * admin field write (`applyCorrection`).
 */
export interface StoredIpo {
  priceRangeMin: number | null;
  priceRangeMax: number | null;
  issuePrice: number | null;
  lotSize: number | null;
  faceValue: number | null;
  issueSize: number | null;
  openDate: string | null;
  closeDate: string | null;
  allotmentDate: string | null;
  listingDate: string | null;
  /** financial_data per-year figures in Rs crore. */
  revenueFy2022?: number | null; revenueFy2023?: number | null; revenueFy2024?: number | null;
  totalIncomeFy2022?: number | null; totalIncomeFy2023?: number | null; totalIncomeFy2024?: number | null;
  profitFy2022?: number | null; profitFy2023?: number | null; profitFy2024?: number | null;
  ebitdaFy2022?: number | null; ebitdaFy2023?: number | null; ebitdaFy2024?: number | null;
}

export interface CorrectionRequest {
  field: string;
  /** What the person saw stored; `blank` for no value, `floor-cap` for price_band. */
  expected: string;
  /** The new value, `floor-cap` for price_band, or `blank`. */
  value: string;
  evidence: string;
  /** Needed with `issue_size`: the number of shares offered. */
  shares?: string;
  /** Needed with `blank`. */
  reason?: string;
}

export interface CorrectionWrite {
  tableName: 'ipos' | 'listing_performance' | 'financial_data';
  fieldName: keyof StoredIpo;
  value: number | string | null;
}

export type CorrectionPlan = { ok: true; writes: CorrectionWrite[] } | { ok: false; reason: string };

const NUMBER_FIELDS = { price_min: 'priceRangeMin', price_max: 'priceRangeMax', issue_price: 'issuePrice', lot_size: 'lotSize', face_value: 'faceValue', issue_size: 'issueSize' } as const;
const DATE_FIELDS = { open_date: 'openDate', close_date: 'closeDate', allotment_date: 'allotmentDate', listing_date: 'listingDate' } as const;
const PER_YEAR = [['revenue', 'revenueFy'], ['total_income', 'totalIncomeFy'], ['profit', 'profitFy'], ['ebitda', 'ebitdaFy']] as const;
export const YEAR_FIELDS = Object.fromEntries(
  PER_YEAR.flatMap(([field, column]) => ([2022, 2023, 2024] as const).map((y) => [`${field}_fy${y}`, `${column}${y}` as const])),
);
export const CORRECTABLE_FIELDS = ['price_band', ...Object.keys(NUMBER_FIELDS), ...Object.keys(DATE_FIELDS), ...Object.keys(YEAR_FIELDS)];

const EVIDENCE_HOSTS = ['bseindia.com', 'nseindia.com', 'sebi.gov.in'];
/** Whole-share rounding of a printed issue size. */
const SIZE_TOLERANCE = 0.005;
/** SEBI ICDR: the cap of a price band is at most 120% of the floor. */
const MAX_CAP_TO_FLOOR = 1.2;

const no = (reason: string): CorrectionPlan => ({ ok: false, reason });

export function isOfficialEvidence(link: string): boolean {
  try {
    const url = new URL(link);
    return url.protocol === 'https:' && !url.username && EVIDENCE_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

/** A real calendar day written YYYY-MM-DD: built in UTC, so a day past the month's end does not roll over. */
function isDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const built = new Date(Date.UTC(year, month - 1, day));
  return built.getUTCFullYear() === year && built.getUTCMonth() === month - 1 && built.getUTCDate() === day;
}
const toNumber = (v: string) => (/^\d+(\.\d+)?$/.test(v) && Number(v) > 0 ? Number(v) : null);
const show = (v: number | string | null) => (v === null ? 'blank' : String(v));
/** Rs crore as stored: at most two decimals; only profit and EBITDA can be a loss. */
const toCrore = (v: string, field: string) =>
  (/^-?\d+(\.\d{1,2})?$/.test(v) && Number(v) !== 0 && (Number(v) > 0 || /^(profit|ebitda)_/.test(field)) ? Number(v) : null);

/** The reader's widest year-on-year step (SME). A lakh figure typed as crore is 100 times too big. */
const MAX_INCOME_STEP = 20;
/** A loss can be larger than the year's income, but not many times the largest income stored. */
const MAX_LOSS_TO_INCOME = 3;

const INCOME_COLUMNS = Object.values(YEAR_FIELDS).filter((c) => /^(totalIncome|revenue)Fy/.test(c));

/** Revenue, profit and EBITDA are parts of total income, so none can be above it in the same year. */
function yearProblem(next: StoredIpo, fieldName: string): string | null {
  const year = fieldName.slice(-4) as '2022' | '2023' | '2024';
  const total = next[`totalIncomeFy${year}`];
  if (total === null || total === undefined) return null;
  for (const part of ['revenue', 'profit', 'ebitda'] as const) {
    const value = next[`${part}Fy${year}`];
    if (value !== null && value !== undefined && value > total * 1.001) return `${part} ${value} would be above total income ${total} for FY${year}`;
  }
  return null;
}

/** The new figure must be a size the other stored income figures allow; with none stored it is not written. */
function sizeProblem(next: StoredIpo, fieldName: keyof StoredIpo): string | null {
  const value = next[fieldName] as number | null | undefined;
  if (value === null || value === undefined) return null;
  const incomes = INCOME_COLUMNS.filter((c) => c !== fieldName)
    .map((c) => next[c])
    .filter((v): v is number => typeof v === 'number' && v > 0);
  if (incomes.length === 0) return `${value} is not written: nothing stored (total income or revenue) to check its size against`;
  const largest = Math.max(...incomes);
  const fits = INCOME_COLUMNS.includes(fieldName as (typeof INCOME_COLUMNS)[number])
    ? incomes.some((i) => value <= i * MAX_INCOME_STEP && value >= i / MAX_INCOME_STEP)
    : value <= largest && -value <= largest * MAX_LOSS_TO_INCOME;
  return fits ? null : `${value} is an impossible size beside the stored income figures (${incomes.join(', ')} Rs crore); check the unit`;
}

function bandProblem(next: StoredIpo, changed: ReadonlySet<keyof StoredIpo>): string | null {
  const { priceRangeMin: floor, priceRangeMax: cap, faceValue, issuePrice } = next;
  const band = changed.has('priceRangeMin') || changed.has('priceRangeMax');
  if (band || changed.has('faceValue')) {
    const low = floor ?? cap;
    if (low !== null && faceValue !== null && low < faceValue) return `price ${low} is below the face value ${faceValue}`;
  }
  if (band && floor !== null && cap !== null) {
    if (floor > cap) return `floor ${floor} is above cap ${cap}`;
    if (cap > floor * MAX_CAP_TO_FLOOR + 1e-9) return `cap ${cap} is more than 20% above floor ${floor}`;
  }
  if ((band || changed.has('issuePrice')) && issuePrice !== null) {
    if ((floor !== null && issuePrice < floor) || (cap !== null && issuePrice > cap)) {
      return `issue price ${issuePrice} would not be inside the band ${show(floor)}-${show(cap)}`;
    }
  }
  return null;
}

const tableOf = (field: keyof StoredIpo): CorrectionWrite['tableName'] =>
  field === 'issuePrice' ? 'listing_performance' : (Object.values(YEAR_FIELDS) as string[]).includes(field) ? 'financial_data' : 'ipos';

export function planCorrection(req: CorrectionRequest, stored: StoredIpo): CorrectionPlan {
  if (!CORRECTABLE_FIELDS.includes(req.field)) return no(`field must be one of ${CORRECTABLE_FIELDS.join(', ')}`);
  if (!isOfficialEvidence(req.evidence)) return no('evidence must be an https link on bseindia.com, nseindia.com or sebi.gov.in');
  const expected = req.expected.trim();
  const value = req.value.trim();
  const blank = value === 'blank';
  if (blank && !req.reason?.trim()) return no('setting a value blank needs a reason');

  let targets: Array<{ fieldName: keyof StoredIpo; value: number | string | null }>;
  if (req.field in YEAR_FIELDS) {
    const fieldName = YEAR_FIELDS[req.field];
    const have = stored[fieldName] ?? null;
    if (have === null ? expected !== 'blank' : Number(expected) !== have) return no(`stored value is ${show(have)}, not ${expected}`);
    const next = blank ? null : toCrore(value, req.field);
    if (!blank && next === null) return no(`${value} is not a Rs crore figure for ${req.field}`);
    targets = [{ fieldName, value: next }];
  } else if (req.field === 'price_band') {
    const have = `${show(stored.priceRangeMin)}-${show(stored.priceRangeMax)}`;
    if (expected !== have && !(expected === 'blank' && have === 'blank-blank')) return no(`stored value is ${have}, not ${expected}`);
    const parts = blank ? [null, null] : value.split('-').map((p) => toNumber(p));
    if (!blank && (parts.length !== 2 || parts.some((p) => p === null || !Number.isInteger(p)))) return no('a price band is written floor-cap in whole rupees, for example 74-78');
    targets = [{ fieldName: 'priceRangeMin', value: parts[0] }, { fieldName: 'priceRangeMax', value: parts[1] }];
  } else if (req.field in DATE_FIELDS) {
    const fieldName = DATE_FIELDS[req.field as keyof typeof DATE_FIELDS];
    const have = stored[fieldName];
    if (expected !== show(have)) return no(`stored value is ${show(have)}, not ${expected}`);
    if (!blank && !isDate(value)) return no(`${value} is not a date YYYY-MM-DD`);
    targets = [{ fieldName, value: blank ? null : value }];
  } else {
    const fieldName = NUMBER_FIELDS[req.field as keyof typeof NUMBER_FIELDS];
    const have = stored[fieldName] as number | null;
    if (have === null ? expected !== 'blank' : Number(expected) !== have) return no(`stored value is ${show(have)}, not ${expected}`);
    const next = blank ? null : toNumber(value);
    if (!blank && next === null) return no(`${value} is not a positive number`);
    if (next !== null && fieldName !== 'issueSize' && fieldName !== 'faceValue' && !Number.isInteger(next)) return no(`${req.field} must be a whole number`);
    targets = [{ fieldName, value: next }];
  }

  const changes = targets.filter((t) => t.value !== stored[t.fieldName]);
  if (changes.length === 0) return no('nothing to change: the value is already stored');
  const next = { ...stored, ...Object.fromEntries(changes.map((c) => [c.fieldName, c.value])) } as StoredIpo;
  const changed = new Set(changes.map((c) => c.fieldName));

  const band = bandProblem(next, changed);
  if (band) return no(band);
  if (req.field in YEAR_FIELDS) {
    const problem = yearProblem(next, YEAR_FIELDS[req.field]) ?? sizeProblem(next, YEAR_FIELDS[req.field]);
    if (problem) return no(problem);
  }

  if (changed.has('issueSize') && next.issueSize !== null) {
    const shares = toNumber(req.shares?.trim() ?? '');
    const price = next.priceRangeMax ?? next.issuePrice;
    if (shares === null || !Number.isInteger(shares)) return no('an issue size needs the number of shares offered (shares)');
    if (price === null) return no('an issue size needs a stored price to check it against');
    if (Math.abs(shares * price - next.issueSize) > next.issueSize * SIZE_TOLERANCE) {
      return no(`issue size ${next.issueSize} does not fit ${shares} shares at ${price} (${shares * price})`);
    }
  }

  const dates = [next.openDate, next.closeDate, next.allotmentDate, next.listingDate].filter((d): d is string => d !== null);
  if ([...changed].some((f) => f.endsWith('Date')) && dates.some((d, i) => i > 0 && d < dates[i - 1])) {
    return no('dates out of order: open, close, allotment, listing');
  }

  // Each single write must leave a possible band: raise the cap before the floor, lower the floor before the cap.
  const capFirst = changed.has('priceRangeMin') && changed.has('priceRangeMax') && (next.priceRangeMax ?? 0) >= (stored.priceRangeMin ?? 0)
    && (next.priceRangeMin ?? 0) > (stored.priceRangeMin ?? 0);
  if (capFirst) changes.reverse();
  return { ok: true, writes: changes.map((c) => ({ tableName: tableOf(c.fieldName), ...c })) };
}
