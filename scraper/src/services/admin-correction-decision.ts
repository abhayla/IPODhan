import { ipoStatusEnum } from '@ipodhan/shared/db/schema';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';

/**
 * The rules of the manual correction workflow (row E-price-band-face-value-maruti): when one IPO may be corrected
 * by hand (requirement 13.1, D186), what proof is needed, and when a new value is impossible. Pure; the write is the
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
  status?: string | null;
  /** ipo_details timetable dates. */
  basisOfAllotmentDate?: string | null; initiationOfRefundsDate?: string | null; creditOfSharesDate?: string | null;
  /** ipo_details offer split, rupees like issueSize. */
  freshIssue?: number | null; ofsIssue?: number | null;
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
  /** Tracker row of the cause, for example E-c21 or W13-04. */
  causeRow?: string;
  /** Why no fix of the cause will be live in time (D186). */
  noFixReason?: string;
  /** The coordinator's written exception: opens a field or IPO outside the rule, nothing else. */
  exception?: string;
}

export interface CorrectionWrite {
  tableName: 'ipos' | 'ipo_details' | 'listing_performance' | 'financial_data';
  fieldName: keyof StoredIpo;
  value: number | string | null;
}

/** The inputs of the run that puts the old value back. The field stays admin-held either way. */
export interface CorrectionUndo { field: string; expected: string; value: string }

export type CorrectionPlan = { ok: true; writes: CorrectionWrite[]; undo: CorrectionUndo } | { ok: false; reason: string };

const NUMBER_FIELDS = { price_min: 'priceRangeMin', price_max: 'priceRangeMax', issue_price: 'issuePrice', lot_size: 'lotSize', face_value: 'faceValue', issue_size: 'issueSize' } as const;
const DATE_FIELDS = { open_date: 'openDate', close_date: 'closeDate', allotment_date: 'allotmentDate', listing_date: 'listingDate' } as const;
// Return on equity and debt to equity are left out on purpose: an admin save is shown with no year named
// (OD-102), and a ratio without its year can mislead.
const DETAIL_DATE_FIELDS = { basis_of_allotment_date: 'basisOfAllotmentDate', refund_date: 'initiationOfRefundsDate', credit_date: 'creditOfSharesDate' } as const;
const SPLIT_FIELDS = { fresh_issue: 'freshIssue', ofs_issue: 'ofsIssue' } as const;
const PER_YEAR = [['revenue', 'revenueFy'], ['total_income', 'totalIncomeFy'], ['profit', 'profitFy'], ['ebitda', 'ebitdaFy']] as const;
export const YEAR_FIELDS = Object.fromEntries(
  PER_YEAR.flatMap(([field, column]) => ([2022, 2023, 2024] as const).map((y) => [`${field}_fy${y}`, `${column}${y}` as const])),
);
export const CORRECTABLE_FIELDS = ['price_band', ...Object.keys(NUMBER_FIELDS), ...Object.keys(DATE_FIELDS), ...Object.keys(YEAR_FIELDS),
  'status', ...Object.keys(DETAIL_DATE_FIELDS), ...Object.keys(SPLIT_FIELDS)];

const EVIDENCE_HOSTS = ['bseindia.com', 'nseindia.com', 'sebi.gov.in'];
/** Whole-share rounding of a printed issue size. */
const SIZE_TOLERANCE = 0.005;
/** SEBI ICDR: the cap of a price band is at most 120% of the floor. */
const MAX_CAP_TO_FLOOR = 1.2;
/** A non-zero offer split below this is a crore figure typed where rupees belong. */
const MIN_SPLIT_RUPEES = 100_000;

/** The values people act on before bidding (D186); any other field needs the written exception. */
const ACTED_ON_FIELDS: readonly string[] = ['status', ...Object.keys(DATE_FIELDS), ...Object.keys(DETAIL_DATE_FIELDS),
  'price_band', 'price_min', 'price_max', 'issue_price', 'lot_size', 'issue_size'];
const OPENS_WITHIN_DAYS = 2;
/** A tracker row id: A7, B4b, C39, W13-04, E-correct-field-more-fields. */
const CAUSE_ROW = /^([A-E]\d+[a-z]?|[A-Z]\d*-[A-Za-z0-9]+(-[A-Za-z0-9]+)*)$/;
/** A written reason or exception is a sentence, not a tick. */
const isWritten = (v: string | undefined) => (v?.trim().split(/\s+/).filter(Boolean).length ?? 0) >= 3;
/** No IPO is this small in rupees: below it, a crore or lakh figure was typed. */
const MIN_ISSUE_SIZE_RUPEES = 10_000_000;
/** The money one lot costs, in rupees. Outside this a lot or price is in the wrong unit (paise, an amount, lots). */
const LOT_VALUE_RUPEES = { min: 5_000, max: 1_000_000 };
/** With no sound lot to check against, a price above this is taken as paise or an amount (IPO prices stay well below). */
const MAX_UNCHECKED_PRICE = 5_000;
/** An extension is filed by the close day, so a date correction cannot reopen an issue closed longer ago. */
const REOPEN_DAYS = 7;
/** Rs crore: at or above this a rupee figure was typed. */
const MAX_CRORE = 10_000_000;

const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Open for bidding today, or opening within the next two days. Judged by the dates: the status may be what is wrong. */
function isOpenOrOpensSoon(row: StoredIpo, today: string): boolean {
  const { openDate, closeDate } = row;
  if (openDate === null) return false;
  if (openDate >= today) return openDate <= addDays(today, OPENS_WITHIN_DAYS);
  return closeDate !== null && closeDate >= today;
}

function lotValue(row: StoredIpo, priceField: 'issuePrice' | 'priceRangeMax' | 'priceRangeMin'): number | null {
  const price = priceField === 'priceRangeMax' ? row.priceRangeMax ?? row.issuePrice : row[priceField];
  return price === null || row.lotSize === null ? null : price * row.lotSize;
}
const outsideLot = (v: number | null) => v !== null && (v < LOT_VALUE_RUPEES.min || v > LOT_VALUE_RUPEES.max);

/** A typed lot is always judged; a price is judged by the stored lot, or by an absolute limit when that lot cannot. */
function unitProblem(stored: StoredIpo, next: StoredIpo, changed: ReadonlySet<keyof StoredIpo>): string | null {
  if (changed.has('issueSize') && next.issueSize !== null && next.issueSize < MIN_ISSUE_SIZE_RUPEES) {
    return `issue size is written in rupees; ${next.issueSize} looks like a crore or lakh figure`;
  }
  const prices = (['priceRangeMin', 'priceRangeMax', 'issuePrice'] as const).filter((f) => changed.has(f));
  if (!changed.has('lotSize') && prices.length === 0) return null;
  // A band with only its floor has no cap to judge by: a new floor is judged by itself.
  const loneFloor = !changed.has('lotSize') && changed.has('priceRangeMin') && next.priceRangeMax === null;
  const priceField = changed.has('issuePrice') ? 'issuePrice' : loneFloor ? 'priceRangeMin' : 'priceRangeMax';
  const value = lotValue(next, priceField);
  const outside = () => `one lot would cost ${value} rupees (expected ${LOT_VALUE_RUPEES.min} to ${LOT_VALUE_RUPEES.max}): check the unit of the lot (shares) and the price (rupees)`;
  if (changed.has('lotSize')) {
    if (next.lotSize === null) return null;
    if (value === null) return 'there is no stored price to check the lot against: correct the price first';
    return outsideLot(value) ? outside() : null;
  }
  const before = lotValue(stored, priceField);
  if (value === null || outsideLot(before)) {
    const high = prices.map((f) => next[f]).find((p) => p !== null && p !== undefined && p > MAX_UNCHECKED_PRICE);
    return high ? `${high} is not a price in rupees that can be checked here (above ${MAX_UNCHECKED_PRICE}): check the unit` : null;
  }
  return outsideLot(value) ? outside() : null;
}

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

/** Revenue and profit are parts of total income, so neither can be above it in the same year. */
function yearProblem(next: StoredIpo, fieldName: string): string | null {
  const year = fieldName.slice(-4) as '2022' | '2023' | '2024';
  const total = next[`totalIncomeFy${year}`];
  if (total === null || total === undefined) return null;
  for (const part of ['revenue', 'profit'] as const) {
    const value = next[`${part}Fy${year}`];
    if (value !== null && value !== undefined && value > total * 1.001) return `${part} ${value} would be above total income ${total} for FY${year}`;
  }
  return null;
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

function tableOf(field: keyof StoredIpo): CorrectionWrite['tableName'] {
  const name = field as string;
  if (name === 'issuePrice') return 'listing_performance';
  if ((Object.values(YEAR_FIELDS) as string[]).includes(name)) return 'financial_data';
  return ([...Object.values(DETAIL_DATE_FIELDS), ...Object.values(SPLIT_FIELDS)] as string[]).includes(name) ? 'ipo_details' : 'ipos';
}

/** Fresh issue and offer for sale are parts of the issue size: neither, nor their sum, can exceed it. */
function splitProblem(next: StoredIpo): string | null {
  const { issueSize, freshIssue, ofsIssue } = next;
  if (issueSize === null) return null;
  const sum = (freshIssue ?? 0) + (ofsIssue ?? 0);
  if (sum > issueSize * (1 + SIZE_TOLERANCE)) return `fresh issue ${show(freshIssue ?? null)} plus offer for sale ${show(ofsIssue ?? null)} is above the issue size ${issueSize}`;
  return null;
}

export function planCorrection(req: CorrectionRequest, stored: StoredIpo, today: string = istDayIso()): CorrectionPlan {
  if (!CORRECTABLE_FIELDS.includes(req.field)) return no(`field must be one of ${CORRECTABLE_FIELDS.join(', ')}`);
  if (!isOfficialEvidence(req.evidence)) return no('a proof link is needed: an https page on bseindia.com, nseindia.com or sebi.gov.in');
  if (!CAUSE_ROW.test(req.causeRow?.trim() ?? '')) return no('name the tracker row of the cause (cause_row), for example E-c21 or W13-04');
  if (!isWritten(req.noFixReason)) return no('write why no fix of the cause will be live in time (no_fix_reason, at least three words)');
  const excepted = isWritten(req.exception);
  if (!excepted && !ACTED_ON_FIELDS.includes(req.field)) {
    return no(`${req.field} is not a value people act on (status, dates, price, lot, issue size): fix the cause, or give the coordinator's written exception`);
  }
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
  } else if (req.field === 'status') {
    const have = stored.status ?? null;
    if (expected !== show(have)) return no(`stored value is ${show(have)}, not ${expected}`);
    if (!(ipoStatusEnum.enumValues as readonly string[]).includes(value)) return no(`status must be one of ${ipoStatusEnum.enumValues.join(', ')}`);
    targets = [{ fieldName: 'status', value }];
  } else if (req.field in DETAIL_DATE_FIELDS) {
    const fieldName = DETAIL_DATE_FIELDS[req.field as keyof typeof DETAIL_DATE_FIELDS];
    const have = stored[fieldName] ?? null;
    if (expected !== show(have)) return no(`stored value is ${show(have)}, not ${expected}`);
    if (!blank && !isDate(value)) return no(`${value} is not a date YYYY-MM-DD`);
    if (!blank && stored.closeDate !== null && value < stored.closeDate) return no(`${value} is before the close date ${stored.closeDate}`);
    targets = [{ fieldName, value: blank ? null : value }];
  } else if (req.field in SPLIT_FIELDS) {
    const fieldName = SPLIT_FIELDS[req.field as keyof typeof SPLIT_FIELDS];
    const have = stored[fieldName] ?? null;
    if (have === null ? expected !== 'blank' : Number(expected) !== have) return no(`stored value is ${show(have)}, not ${expected}`);
    const next = blank ? null : /^\d+(\.\d{1,2})?$/.test(value) ? Number(value) : NaN;
    if (next !== null && (Number.isNaN(next) || (next !== 0 && next < MIN_SPLIT_RUPEES))) return no(`${value} is not an amount in rupees (251.81 crore is 2518100000)`);
    targets = [{ fieldName, value: next }];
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
  if (!excepted && (stored.status === 'LISTED' || stored.status === 'DELISTED' || (stored.listingDate !== null && stored.listingDate <= today))) {
    return no("this IPO is listed, so it is not open: fix the cause, or give the coordinator's written exception");
  }
  // A date correction counts by the stored dates or the corrected ones: an extended issue reads closed until corrected.
  const reopens = (stored.closeDate === null || stored.closeDate >= addDays(today, -REOPEN_DAYS)) && isOpenOrOpensSoon(next, today);
  if (!excepted && !isOpenOrOpensSoon(stored, today) && !reopens) {
    return no(`this IPO is not open and does not open within ${OPENS_WITHIN_DAYS} days (open ${show(stored.openDate)}, close ${show(stored.closeDate)}, today ${today}): fix the cause, or give the coordinator's written exception`);
  }

  const band = bandProblem(next, changed);
  if (band) return no(band);
  const unit = unitProblem(stored, next, changed);
  if (unit) return no(unit);
  if (req.field in YEAR_FIELDS) {
    const figure = next[YEAR_FIELDS[req.field]] as number | null;
    if (figure !== null && Math.abs(figure) >= MAX_CRORE) return no(`${figure} is not a Rs crore figure: it looks like rupees`);
    const year = yearProblem(next, YEAR_FIELDS[req.field]);
    if (year) return no(year);
  }

  if (changed.has('freshIssue') || changed.has('ofsIssue')) {
    const split = splitProblem(next);
    if (split) return no(split);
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
  if (Object.values(DATE_FIELDS).some((f) => changed.has(f)) && dates.some((d, i) => i > 0 && d < dates[i - 1])) {
    return no('dates out of order: open, close, allotment, listing');
  }

  // Each single write must leave a possible band: raise the cap before the floor, lower the floor before the cap.
  const capFirst = changed.has('priceRangeMin') && changed.has('priceRangeMax') && (next.priceRangeMax ?? 0) >= (stored.priceRangeMin ?? 0)
    && (next.priceRangeMin ?? 0) > (stored.priceRangeMin ?? 0);
  if (capFirst) changes.reverse();
  const asText = (row: StoredIpo) => (req.field === 'price_band'
    ? `${show(row.priceRangeMin)}-${show(row.priceRangeMax)}`
    : show(row[changes[0].fieldName] ?? null));
  const undo = { field: req.field, expected: asText(next).replace('blank-blank', 'blank'), value: asText(stored).replace('blank-blank', 'blank') };
  return { ok: true, writes: changes.map((c) => ({ tableName: tableOf(c.fieldName), ...c })), undo };
}
