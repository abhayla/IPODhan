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
  tableName: 'ipos' | 'listing_performance';
  fieldName: keyof StoredIpo;
  value: number | string | null;
}

export type CorrectionPlan = { ok: true; writes: CorrectionWrite[] } | { ok: false; reason: string };

const NUMBER_FIELDS = { price_min: 'priceRangeMin', price_max: 'priceRangeMax', issue_price: 'issuePrice', lot_size: 'lotSize', face_value: 'faceValue', issue_size: 'issueSize' } as const;
const DATE_FIELDS = { open_date: 'openDate', close_date: 'closeDate', allotment_date: 'allotmentDate', listing_date: 'listingDate' } as const;
export const CORRECTABLE_FIELDS = ['price_band', ...Object.keys(NUMBER_FIELDS), ...Object.keys(DATE_FIELDS)];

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

export function planCorrection(req: CorrectionRequest, stored: StoredIpo): CorrectionPlan {
  if (!CORRECTABLE_FIELDS.includes(req.field)) return no(`field must be one of ${CORRECTABLE_FIELDS.join(', ')}`);
  if (!isOfficialEvidence(req.evidence)) return no('evidence must be an https link on bseindia.com, nseindia.com or sebi.gov.in');
  const expected = req.expected.trim();
  const value = req.value.trim();
  const blank = value === 'blank';
  if (blank && !req.reason?.trim()) return no('setting a value blank needs a reason');

  let targets: Array<{ fieldName: keyof StoredIpo; value: number | string | null }>;
  if (req.field === 'price_band') {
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
  return { ok: true, writes: changes.map((c) => ({ tableName: c.fieldName === 'issuePrice' ? 'listing_performance' : 'ipos', ...c })) };
}
