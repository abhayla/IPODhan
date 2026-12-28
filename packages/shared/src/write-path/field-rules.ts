import { addWeekdays, parseIstDate, weekdaysInclusive } from './date-parse';
import { activeLimit, LIMIT_KEYS as K, type RegulatoryLimitRow } from './regulatory-limits';

// D14, D17, D20, D36, D37 and field-rules-draft-2026-12-17.md: per-field type, format, range and
// cross-checks. REJECT = the claim is refused and saves nothing; FLAG = kept, shown to review.
// Nothing here corrects a value. A limit is read from the dated limits table: a verified row
// rejects, an unverified row or one of our own sanity bounds only flags; a missing row checks nothing.
export type RuleSeverity = 'REJECT' | 'FLAG';
export interface FieldRuleIssue {
  code: string;
  field: string;
  severity: RuleSeverity;
  message: string;
}

export interface IpoFieldInput {
  openDate?: string | null;
  closeDate?: string | null;
  allotmentDate?: string | null;
  refundDate?: string | null;
  listingDate?: string | null;
  priceMin?: number | null;
  priceMax?: number | null;
  /** A lone final price (D17): its own claim, never half a band. */
  finalPrice?: number | null;
  faceValue?: number | null;
  lotSize?: number | null;
  issueType?: 'BOOK_BUILDING' | 'FIXED_PRICE' | 'HYBRID' | null;
  issueSizeInr?: number | null;
  freshIssueInr?: number | null;
  ofsIssueInr?: number | null;
  listingPrice?: number | null;
  status?: 'UPCOMING' | 'OPEN' | 'CLOSED' | 'LISTED' | 'WITHDRAWN' | 'POSTPONED' | 'DELISTED' | null;
}

export interface FieldRuleContext {
  /** Board of the IPO (D9, D21). null = unknown: segment-specific limits are not applied. */
  segment: 'MAINBOARD' | 'SME' | null;
  limits: readonly RegulatoryLimitRow[];
  /** Today's IST calendar date, read from the clock by the caller. */
  today: string;
}

export function validateFieldRules(input: IpoFieldInput, ctx: FieldRuleContext): FieldRuleIssue[] {
  const issues: FieldRuleIssue[] = [];
  const add = (code: string, field: string, severity: RuleSeverity, message: string) => issues.push({ code, field, severity, message });

  const dates: Record<string, string | null> = {};
  for (const [field, raw] of Object.entries({
    open_date: input.openDate, close_date: input.closeDate, allotment_date: input.allotmentDate,
    refund_date: input.refundDate, listing_date: input.listingDate,
  })) {
    dates[field] = null;
    if (raw == null) continue;
    const p = parseIstDate(raw);
    if ('iso' in p) dates[field] = p.iso;
    else add(p.code, field, 'REJECT', `${field}: "${raw}" is not a clear calendar date`);
  }
  const { open_date: open, close_date: close, allotment_date: allot, refund_date: refund, listing_date: listing } = dates;
  const limit = (key: string, onDate: string | null) => activeLimit(ctx.limits, key, ctx.segment, onDate ?? ctx.today);
  const num = (row: RegulatoryLimitRow, key: string) => row.value[key] as number;
  const sev = (row: RegulatoryLimitRow): RuleSeverity => (row.verified ? 'REJECT' : 'FLAG');

  if (!ctx.segment) add('SEGMENT_UNKNOWN', 'segment', 'FLAG', 'board unknown: segment-specific limits were not applied (D21)');

  // ---- dates
  if (open && close) {
    if (close < open) add('CLOSE_BEFORE_OPEN', 'close_date', 'REJECT', `close ${close} is before open ${open}`);
    else {
      const days = limit(K.bidPeriod, open);
      const weekdays = weekdaysInclusive(open, close);
      // Holidays only remove working days, so too few weekdays is certain and too many is not.
      if (days && weekdays < num(days, 'min')) add('OPEN_PERIOD_TOO_SHORT', 'close_date', sev(days), `${weekdays} working days at most, minimum ${num(days, 'min')} (${days.source})`);
      if (days && weekdays > num(days, 'max')) add('OPEN_PERIOD_TOO_LONG', 'close_date', 'FLAG', `${weekdays} weekdays open, maximum ${num(days, 'max')} working days (${days.source})`);
    }
  }
  if (close && allot && allot < close) add('ALLOTMENT_BEFORE_CLOSE', 'allotment_date', 'REJECT', `allotment ${allot} is before close ${close}`);
  if (allot && refund && refund < allot) add('REFUND_BEFORE_ALLOTMENT', 'refund_date', 'REJECT', `refund ${refund} is before allotment ${allot}`);
  if (close && listing) {
    const cycle = limit(K.listingTimeline, open ?? close);
    if (listing <= close) add('LISTING_BEFORE_CLOSE', 'listing_date', 'REJECT', `listing ${listing} is not after close ${close}`);
    else if (cycle) {
      // The circular says listing happens within T+N, so a different day is a flag, never a reject.
      const n = num(cycle, 'listing_t_plus_working_days');
      const expected = addWeekdays(close, n);
      if (listing !== expected) add('LISTING_NOT_TN', 'listing_date', 'FLAG', `listing ${listing} is not T+${n} (${expected}); a holiday may explain it (${cycle.source})`);
    }
  }

  // ---- price (D14, D17)
  const { priceMin: min, priceMax: max, faceValue: face, issueType } = input;
  for (const [field, v] of [['price_min', min], ['price_max', max], ['final_price', input.finalPrice], ['face_value', face]] as const) {
    if (v != null && !(v > 0)) add('PRICE_NOT_POSITIVE', field, 'REJECT', `${field} must be above 0`);
  }
  const bandHalf = (min == null) !== (max == null);
  if (bandHalf) add('PRICE_BAND_HALF', min == null ? 'price_min' : 'price_max', 'REJECT', 'only one end of the band is present; a band needs both ends (a lone price is a final_price claim)');
  if (min != null && max != null) {
    if (max < min) add('BAND_MAX_BELOW_MIN', 'price_max', 'REJECT', `band max ${max} is below min ${min}`);
    else {
      const cap = limit(K.priceBandCapMax, open);
      if (cap && max > (min * num(cap, 'max_pct')) / 100) add('BAND_CAP_OVER_120PCT', 'price_max', sev(cap), `cap ${max} is above ${num(cap, 'max_pct')}% of floor ${min} (${cap.source})`);
      // ICDR 29(2) proviso is about a price band; a one-price (fixed) issue is not held to it.
      const capMin = min < max ? limit(K.priceBandCapMin, open) : null;
      if (capMin && max < (min * num(capMin, 'min_pct')) / 100) add('BAND_CAP_UNDER_105PCT', 'price_max', sev(capMin), `cap ${max} is below ${num(capMin, 'min_pct')}% of floor ${min} (${capMin.source})`);
      if (min === max && issueType && issueType !== 'FIXED_PRICE') add('FIXED_PRICE_NOT_STATED', 'price_max', 'FLAG', 'min equals max but the issue is not stated as fixed-price');
      if (issueType === 'FIXED_PRICE' && min !== max) add('ISSUE_TYPE_PRICE_MISMATCH', 'issue_type', 'REJECT', 'fixed-price issue with a band');
    }
  }
  if (face != null && face > 0) {
    const floor = min ?? input.finalPrice ?? null;
    const rule = limit(K.priceNotBelowFace, open);
    if (rule && floor != null && floor < face) add('FACE_VALUE_ABOVE_PRICE', 'face_value', sev(rule), `face value ${face} is above price ${floor} (${rule.source})`);
  }

  // ---- lot (never guessed: "1.200" is not 1200)
  const { lotSize: lot } = input;
  if (lot != null) {
    if (!Number.isInteger(lot) || lot < 1) add('LOT_NOT_WHOLE_NUMBER', 'lot_size', 'REJECT', `lot ${lot} must be a whole number of at least 1`);
    else {
      if (lot > 100_000) add('LOT_OUT_OF_RANGE', 'lot_size', 'FLAG', `lot ${lot} is above our sanity bound`);
      const top = max ?? input.finalPrice ?? null;
      if (top != null && top > 0 && ctx.segment === 'MAINBOARD') {
        const app = limit(K.minApplication, open);
        if (app && (lot * top < num(app, 'min_value_inr') || lot * top > num(app, 'max_value_inr'))) add('LOT_X_PRICE_OUT_OF_RANGE', 'lot_size', sev(app), `lot ${lot} x price ${top} = ${lot * top} is outside Rs ${num(app, 'min_value_inr')}-${num(app, 'max_value_inr')} (${app.source})`);
      }
      if (top != null && top > 0 && ctx.segment === 'SME') {
        const app = limit(K.minApplication, open);
        const lots = (app?.value.min_lots as number | undefined) ?? 1; // the pre-2025 row states no lot count
        if (app && lot * top * lots <= num(app, 'value_above_inr')) add('SME_APPLICATION_TOO_SMALL', 'lot_size', sev(app), `${lots} lots x ${lot} x ${top} = ${lot * top * lots} is not above Rs ${num(app, 'value_above_inr')} (${app.source})`);
      }
    }
  }

  // ---- size
  const { issueSizeInr: size, freshIssueInr: fresh, ofsIssueInr: ofs } = input;
  if (size != null && fresh != null && ofs != null && Math.abs(fresh + ofs - size) > size * 0.005) {
    add('SIZE_PARTS_NOT_SUM', 'issue_size', 'REJECT', `fresh ${fresh} + OFS ${ofs} differs from issue size ${size}`);
  }
  if (size != null && size > 0 && ofs != null && ctx.segment === 'SME') {
    const cap = limit(K.ofsMaxShare, open);
    if (cap && ofs > (size * num(cap, 'max_pct_of_issue')) / 100) add('SME_OFS_ABOVE_20PCT', 'ofs_issue', sev(cap), `OFS ${ofs} is above ${num(cap, 'max_pct_of_issue')}% of issue size ${size} (${cap.source})`);
  }

  // ---- listing price and status (coordinator ruling: LISTED without a price is a flag)
  const { listingPrice, status } = input;
  const issuePrice = max ?? input.finalPrice ?? null;
  if (listingPrice != null && issuePrice && (listingPrice < issuePrice * 0.05 || listingPrice > issuePrice * 10)) {
    add('LISTING_PRICE_IMPLAUSIBLE', 'listing_price', 'FLAG', `listing price ${listingPrice} against issue price ${issuePrice}`);
  }
  if (status === 'LISTED') {
    if (listing && listing > ctx.today) add('STATUS_CONTRADICTS_DATES', 'status', 'REJECT', `LISTED but listing date ${listing} is after today ${ctx.today}`);
    if (listingPrice == null) add('STATUS_LISTED_NO_PRICE', 'listing_price', 'FLAG', 'LISTED without a listing price');
  }
  if (status === 'OPEN' && open && close && (ctx.today < open || ctx.today > close)) {
    add('STATUS_CONTRADICTS_DATES', 'status', 'REJECT', `OPEN but today ${ctx.today} is outside ${open} to ${close}`);
  }
  return issues;
}

export const rejects = (issues: readonly FieldRuleIssue[]) => issues.filter((i) => i.severity === 'REJECT');

/** SEBI ICDR Reg 29: a band runs from its floor to at most 120% of it. A value that fails is not a reading (D14). */
export function priceBandFailsCheck(floor: unknown, cap: unknown): boolean {
  const min = Number(floor);
  const max = Number(cap);
  if (!(min > 0) || !(max > 0)) return false;
  // Compared in paise: 14.25 to 17.10 is exactly 120% and must not fail on a float.
  return max < min || Math.round(max * 100) * 100 > Math.round(min * 100) * 120;
}

export const PRICE_BAND_ENDS = ['priceRangeMin', 'priceRangeMax'] as const;
export type PriceBandEnd = (typeof PRICE_BAND_ENDS)[number];

/**
 * D203: a price band is one unit. `claimed` is what one source answer states, `after` what the write would leave.
 * Returns the ends the write must give back: every end it would change, when an end the answer states is not taken,
 * when a changing answer states only one end (`bothEnds`), or when the floor would end up above the cap.
 */
export function priceBandEndsToKeep(input: {
  stored: Partial<Record<PriceBandEnd, unknown>>;
  claimed: Partial<Record<PriceBandEnd, unknown>>;
  after: Partial<Record<PriceBandEnd, unknown>>;
  bothEnds?: boolean;
}): PriceBandEnd[] {
  const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const changes = PRICE_BAND_ENDS.filter((end) => num(input.after[end]) !== num(input.stored[end]));
  if (changes.length === 0) return [];
  const stated = PRICE_BAND_ENDS.filter((end) => num(input.claimed[end]) !== null);
  const notTaken = stated.some((end) => num(input.after[end]) !== num(input.claimed[end]));
  const half = input.bothEnds === true && stated.length === 1;
  const floor = num(input.after.priceRangeMin);
  const cap = num(input.after.priceRangeMax);
  return notTaken || half || (floor !== null && cap !== null && cap < floor) ? changes : [];
}
