import type { FieldRuleIssue, RuleSeverity } from './field-rules';
import type { SourceType } from './source-row';

// Spec section 1 and 6 write checks of the new page fields (D53, D62). Pure; REJECT = the claim
// saves nothing, FLAG = kept and listed for review. Nothing is corrected (D36 r5). A check that
// needs a context value the caller does not have is skipped, never guessed.

export interface NewFieldContext {
  companyName?: string | null;
  segment?: 'MAINBOARD' | 'SME' | null;
  sourceType?: SourceType | null;
  priceMin?: number | null;
  priceMax?: number | null;
  issueSizeInr?: number | null;
  freshIssueInr?: number | null;
  ofsIssueInr?: number | null;
  /** Shares offered to the public, including fresh and OFS. */
  offerShares?: number | null;
  freshShares?: number | null;
  ofsShares?: number | null;
  sharesPreIssue?: number | null;
  sharesPostIssue?: number | null;
  lotSize?: number | null;
  closeDate?: string | null;
  allotmentDate?: string | null;
  refundDate?: string | null;
  listingDate?: string | null;
  /** D59: an NSE or BSE subscription reading is already stored for this IPO. */
  exchangeReadingExists?: boolean;
  /** The category times of the previous reading while bidding is open. */
  previousTimes?: Readonly<Record<string, number>>;
}

// The context a check may use, taken only from values stated beside the claim (one gate write or one
// source row). Names may be columns, camelCase properties or field-rules names. Nothing is fetched,
// so exchangeReadingExists and previousTimes (D59, anti-flicker) need a caller that holds the stored reading.
export function newFieldContext(values: Readonly<Record<string, unknown>>): NewFieldContext {
  const byName = new Map(Object.entries(values).map(([k, v]) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), v]));
  const first = (...names: string[]) => names.map((n) => byName.get(n)).find((v) => v !== null && v !== undefined && v !== '');
  // null and '' are "not stated", never zero.
  const num = (v: unknown) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const segment = first('segment');
  const shares = (first('issue_size_shares') ?? {}) as { total?: unknown; fresh?: unknown; ofs?: unknown };
  const companyName = first('company_name');
  return {
    companyName: typeof companyName === 'string' ? companyName.trim() : null,
    segment: segment === 'MAINBOARD' || segment === 'SME' ? segment : null,
    priceMin: num(first('price_min', 'price_range_min')),
    priceMax: num(first('price_max', 'price_range_max')),
    lotSize: num(first('lot_size')),
    issueSizeInr: num(first('issue_size')),
    freshIssueInr: num(first('fresh_issue')),
    ofsIssueInr: num(first('ofs_issue')),
    offerShares: num(shares.total),
    freshShares: num(shares.fresh),
    ofsShares: num(shares.ofs),
    sharesPreIssue: num(first('shares_pre_issue')),
    closeDate: day(first('close_date')),
    allotmentDate: day(first('allotment_date')),
    refundDate: day(first('refund_date', 'initiation_of_refunds_date')),
    listingDate: day(first('listing_date')),
  };
}

export type NewFieldCheck = (value: any, ctx: NewFieldContext) => FieldRuleIssue[];

const issue = (field: string, code: string, severity: RuleSeverity, message: string): FieldRuleIssue => ({ code, field, severity, message });
const reject = (field: string, code: string, message: string) => issue(field, code, 'REJECT', message);
const flag = (field: string, code: string, message: string) => issue(field, code, 'FLAG', message);
const sum = (xs: (number | null | undefined)[]) => xs.reduce<number>((a, x) => a + (x ?? 0), 0);
const near = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance;

function duplicates(field: string, keys: string[]): FieldRuleIssue[] {
  const seen = new Set<string>();
  const out: FieldRuleIssue[] = [];
  for (const k of keys.map((key) => key.trim().toLowerCase())) {
    if (seen.has(k)) out.push(reject(field, 'DUPLICATE_ROW', `${field}: "${k}" appears twice`));
    seen.add(k);
  }
  return out;
}

export const noCrossCheck: NewFieldCheck = () => [];

export const checkSubscription: NewFieldCheck = (rows: any[], ctx) => {
  const f = 'subscription';
  const out = duplicates(f, rows.map((r) => r.category));
  if (ctx.sourceType === 'CHITTORGARH' && ctx.exchangeReadingExists) out.push(reject(f, 'AGGREGATOR_AFTER_EXCHANGE', 'an exchange reading exists, so Chittorgarh is not used (D59)'));
  for (const r of rows) {
    if (r.sharesBid != null && r.sharesOffered) {
      const times = r.sharesBid / r.sharesOffered;
      if (!near(r.times, times, Math.max(0.01, times * 0.005))) out.push(reject(f, 'TIMES_NOT_BIDS_OVER_OFFERED', `${r.category}: ${r.times}x but bids / offered = ${times.toFixed(2)}x`));
    }
    const before = ctx.previousTimes?.[r.category];
    // Kept and listed, never refused: exchanges revise a figure down, and among exchange readings the newest wins (OD-268).
    if (before != null && r.times < before) out.push(flag(f, 'FIGURE_WENT_DOWN', `${r.category}: ${r.times}x is below the previous ${before}x`));
    if (ctx.segment === 'SME' && r.category === 'EMPLOYEE') out.push(flag(f, 'SME_CATEGORY_UNUSUAL', 'employee row on an SME issue'));
  }
  return out;
};

// D16, D60: close < allotment <= refund <= credit < listing. Never derived.
function dateOrder(field: 'refund_date' | 'credit_date', value: string, ctx: NewFieldContext): FieldRuleIssue[] {
  const out: FieldRuleIssue[] = [];
  const bad = (msg: string) => out.push(reject(field, 'DATE_ORDER', `${field} ${value} ${msg}`));
  if (ctx.closeDate && value <= ctx.closeDate) bad(`is not after close ${ctx.closeDate}`);
  if (ctx.allotmentDate && value < ctx.allotmentDate) bad(`is before allotment ${ctx.allotmentDate}`);
  if (ctx.listingDate && value >= ctx.listingDate) bad(`is not before listing ${ctx.listingDate}`);
  if (field === 'credit_date' && ctx.refundDate && value < ctx.refundDate) bad(`is before refund ${ctx.refundDate}`);
  return out;
}
export const checkRefundDate: NewFieldCheck = (v: string, ctx) => dateOrder('refund_date', v, ctx);
export const checkCreditDate: NewFieldCheck = (v: string, ctx) => dateOrder('credit_date', v, ctx);

export const checkReservation: NewFieldCheck = (rows: any[], ctx) => {
  const f = 'reservation';
  const out = duplicates(f, rows.map((r) => r.category));
  // Sub-rows (anchor, ex-anchor QIB, bNII, sNII) sit inside QIB or NII and are not added again.
  const top = rows.filter((r) => ['QIB', 'NII', 'RETAIL', 'EMPLOYEE', 'SHAREHOLDER', 'MARKET_MAKER'].includes(r.category));
  if (ctx.offerShares && top.length && top.every((r) => r.shares != null)) {
    const total = sum(top.map((r) => r.shares));
    if (!near(total, ctx.offerShares, ctx.lotSize ?? 1)) out.push(reject(f, 'RESERVATION_NOT_SUM', `categories sum to ${total}, offer is ${ctx.offerShares}`));
  }
  if (ctx.offerShares) {
    for (const r of rows) {
      if (r.shares != null && r.pctTotalIssue != null && !near(r.pctTotalIssue, (r.shares / ctx.offerShares) * 100, 0.05)) {
        out.push(reject(f, 'PCT_NOT_SHARES', `${r.category}: ${r.pctTotalIssue}% does not match ${r.shares} of ${ctx.offerShares}`));
      }
    }
  }
  return out;
};

export const checkFinancials: NewFieldCheck = (rows: any[]) => {
  const f = 'financials';
  const out = duplicates(f, rows.map((r) => `${r.fiscalYear}|${r.basis}`));
  if (new Set(rows.map((r) => r.unit)).size > 1) out.push(reject(f, 'MIXED_UNITS', 'one table, more than one unit'));
  for (const r of rows) {
    // D62 balance identity. Liabilities plus net worth may fall short of assets (non-controlling
    // interest, reserves that net worth leaves out), but can never pass them.
    if (r.totalAssets != null && r.totalLiabilities != null && r.netWorth != null && r.totalLiabilities + r.netWorth > r.totalAssets * 1.005) {
      out.push(flag(f, 'BALANCE_SHEET_OVER', `FY${r.fiscalYear}: liabilities ${r.totalLiabilities} + net worth ${r.netWorth} above assets ${r.totalAssets}`));
    }
    if (r.isConsolidated === true && r.basis === 'STANDALONE') out.push(reject(f, 'BASIS_CONTRADICTS', `FY${r.fiscalYear}: standalone row marked consolidated`));
    if (r.totalAssets != null && r.netWorth != null && r.netWorth > r.totalAssets) out.push(flag(f, 'NET_WORTH_ABOVE_ASSETS', `FY${r.fiscalYear}: net worth ${r.netWorth} above assets ${r.totalAssets}`));
    // D62: EPS = PAT / weighted shares within 5%, when the filing states the share count.
    if (r.epsBasic != null && r.pat != null && r.weightedShares) {
      const unit = ({ ABSOLUTE: 1, THOUSAND: 1e3, LAKH: 1e5, MILLION: 1e6, CRORE: 1e7 } as Record<string, number>)[r.unit];
      const eps = unit ? (r.pat * unit) / r.weightedShares : null;
      if (eps != null && !near(r.epsBasic, eps, Math.abs(eps) * 0.05)) out.push(flag(f, 'EPS_NOT_PAT_OVER_SHARES', `FY${r.fiscalYear}: EPS ${r.epsBasic}, PAT / shares ${eps.toFixed(2)}`));
    }
  }
  return out;
};

/**
 * A market maker's portion as a share of the issue. Read from real SME issues: 5.0% (EVENTIONS NSE reply,
 * 1,62,000 of 32,30,400) and 5.04% (Conceptia, 1,31,200 of 26,01,600). The bounds leave room for rounding and a
 * larger reservation; anything outside is a wrong read.
 */
const MARKET_MAKER_SHARE = { min: 0.045, max: 0.1 };

/** A line that is the offer for sale itself, listed among the objects: the sellers' money, not the company's. */
const OFS_LINE = /^\W*(the\s+)?(proceeds\s+(of|from)\s+(the\s+)?)?(offer[\s-]*for[\s-]*sale|ofs)\b/i;

export const checkObjectives: NewFieldCheck = (rows: any[], ctx) => {
  if (ctx.freshIssueInr == null) return [];
  const toRupees = (xs: any[]) => sum(xs.map((r) => r.amount)) * 1e7; // amounts are stored in crores
  const size = ctx.issueSizeInr ?? null;
  const gap = size != null ? Math.max(0, size - ctx.freshIssueInr) : null;
  // An offer for sale line is left out only while it fits inside the offer for sale (or the part not fresh).
  const ofsLines = rows.filter((r) => OFS_LINE.test(r.description));
  const ofsBound = ctx.ofsIssueInr ?? gap;
  const leaveOut = ofsBound != null && toRupees(ofsLines) <= ofsBound * 1.005;
  const rupees = toRupees(rows) - (leaveOut ? toRupees(ofsLines) : 0);
  // An SME fresh issue is often stored net of the market maker portion. With no OFS stored (and none listed),
  // a shortfall the size of a market maker's portion is that portion, so the whole issue is fresh.
  const netOfMarketMaker =
    ctx.segment === 'SME' && ctx.ofsIssueInr == null && !ofsLines.length && size != null && gap != null &&
    gap >= size * MARKET_MAKER_SHARE.min && gap <= size * MARKET_MAKER_SHARE.max;
  const fresh = Math.max(ctx.freshIssueInr, size != null && ctx.ofsIssueInr != null ? size - ctx.ofsIssueInr : 0, netOfMarketMaker ? size : 0);
  if (rupees > fresh * 1.005) return [reject('objectives', 'OBJECTS_ABOVE_FRESH', `objects total ${rupees} is above the fresh issue ${fresh}`)];
  // Accepted only on the market maker reading, which an unstored, unlisted offer for sale would also look like: counted.
  return netOfMarketMaker && rupees > ctx.freshIssueInr * 1.005
    ? [flag('objectives', 'OBJECTS_FRESH_TAKEN_AS_NET_OF_MARKET_MAKER', `objects total ${rupees} is above the stored fresh issue ${ctx.freshIssueInr}, taken as net of the market maker portion of ${size}`)]
    : [];
};

export const checkShareholding: NewFieldCheck = (rows: any[]) => {
  const f = 'shareholding';
  const out = duplicates(f, rows.map((r) => r.holderClass));
  for (const key of ['pctPre', 'pctPost'] as const) {
    if (rows.every((r) => r[key] != null) && !near(sum(rows.map((r) => r[key])), 100, 0.05)) out.push(reject(f, 'PCT_NOT_100', `${key} does not sum to 100`));
  }
  return out;
};

export const checkSharesPostIssue: NewFieldCheck = (post: number, ctx) =>
  ctx.sharesPreIssue != null && ctx.freshShares != null && post !== ctx.sharesPreIssue + ctx.freshShares
    ? [reject('shares_post_issue', 'POST_NOT_PRE_PLUS_FRESH', `post ${post} is not pre ${ctx.sharesPreIssue} + fresh ${ctx.freshShares}`)]
    : [];

/** A size printed in crores to two decimals is up to this far from shares x price. */
const PRINTED_SIZE_ROUNDING_INR = 50_000;
/** An employee discount lowers the rupee size by at most this part of the employee portion at the upper band. */
const MAX_EMPLOYEE_DISCOUNT = 0.1;

/**
 * 4.4: can the counts of one offer table be the ones behind the rupee issue size? It decides whether the
 * table's category and market maker counts are saved at all, so a gap the printed rounding or an employee
 * discount explains still fits; the total count itself stays on D56's one lot (checkIssueSizeShares).
 * `finalPriceFloor` is given for a final prospectus, whose size is at the issue price: any price in the band.
 * Null when the price or the size is not known.
 */
export function shareCountsGiveIssueSize(
  total: number,
  employeeShares: number,
  ctx: Pick<NewFieldContext, 'priceMax' | 'issueSizeInr' | 'lotSize'>,
  finalPriceFloor?: number | null
): boolean | null {
  if (!ctx.priceMax || !ctx.issueSizeInr) return null;
  const slack = Math.max((ctx.lotSize ?? 0) * ctx.priceMax, PRINTED_SIZE_ROUNDING_INR);
  const gap = total * ctx.priceMax - ctx.issueSizeInr;
  const belowUpperBand = finalPriceFloor ? total * Math.max(0, ctx.priceMax - finalPriceFloor) : 0;
  return gap >= -slack && gap <= belowUpperBand + employeeShares * ctx.priceMax * MAX_EMPLOYEE_DISCOUNT + slack;
}

// D56: shares x upper band is the rupee issue size, within one lot. A percentage allowance lets a wrong
// count through on a large issue (0.5% of a large book is lakhs of shares), so a size rounded or
// discounted by more than a lot leaves the count blank (R-GROUP9-1 W1).
export const checkIssueSizeShares: NewFieldCheck = (v: { total?: number; fresh?: number; ofs?: number }, ctx) => {
  const f = 'issue_size_shares';
  const out: FieldRuleIssue[] = [];
  if (v.total != null && v.fresh != null && v.ofs != null && v.fresh + v.ofs !== v.total) out.push(reject(f, 'SIZE_PARTS_NOT_SUM', `fresh ${v.fresh} + OFS ${v.ofs} is not ${v.total}`));
  if (v.total != null && ctx.priceMax && ctx.issueSizeInr && ctx.lotSize) {
    const oneLot = ctx.lotSize * ctx.priceMax;
    const gap = v.total * ctx.priceMax - ctx.issueSizeInr;
    if (Math.abs(gap) > oneLot) {
      out.push(reject(f, 'SHARES_X_BAND_NOT_SIZE', `${v.total} x ${ctx.priceMax} does not give ${ctx.issueSizeInr}`));
    }
  }
  return out;
};

export const checkKpis: NewFieldCheck = (rows: any[]) => duplicates('kpis', rows.map((r) => `${r.name}|${r.periodLabel}`));
export const checkPeers: NewFieldCheck = (rows: any[]) => duplicates('peers', rows.map((r) => r.companyName));

export const checkMarketMakerName: NewFieldCheck = (_v, ctx) =>
  ctx.segment === 'MAINBOARD' ? [reject('market_maker_name', 'MAINBOARD_HAS_NO_MARKET_MAKER', 'a mainboard issue has no market maker')] : [];
export const checkMarketMakerShares: NewFieldCheck = (v: number, ctx) => {
  const f = 'market_maker_shares';
  if (ctx.segment === 'MAINBOARD') return [reject(f, 'MAINBOARD_HAS_NO_MARKET_MAKER', 'a mainboard issue has no market maker')];
  if (!(v > 0)) return [reject(f, 'NOT_POSITIVE', `${v} is not a share count`)];
  if (ctx.offerShares != null && v > ctx.offerShares) return [reject(f, 'ABOVE_OFFER_SHARES', `${v} is above the offer ${ctx.offerShares}`)];
  if (ctx.issueSizeInr && ctx.priceMax) {
    const share = (v * ctx.priceMax) / ctx.issueSizeInr;
    if (share < MARKET_MAKER_SHARE.min || share > MARKET_MAKER_SHARE.max) {
      return [reject(f, 'IMPLAUSIBLE_SHARE_OF_ISSUE', `${v} shares are ${(share * 100).toFixed(1)}% of the issue`)];
    }
  }
  return [];
};

const NOT_A_COMPANY_HOST = /(^|\.)(nseindia\.com|bseindia\.com|bsesme\.com|sebi\.gov\.in|chittorgarh\.com|linkintime\.co\.in|mufg\.com|kfintech\.com|bigshareonline\.com)$/i;
// An exchange or registrar that is itself the issuer: that host is its own site. Never the regulator or an aggregator.
const OWN_SITE_ISSUERS: readonly [host: RegExp, issuer: RegExp][] = [
  [/(^|\.)nseindia\.com$/i, /^national stock exchange of india\b/i],
  [/(^|\.)(bseindia|bsesme)\.com$/i, /^bse\s+(limited|ltd)\b/i],
  [/(^|\.)kfintech\.com$/i, /^kfin\s+technologies\b/i],
  [/(^|\.)bigshareonline\.com$/i, /^bigshare\s+services\b/i],
  [/(^|\.)(linkintime\.co\.in|mufg\.com)$/i, /^(mufg\s+intime|link\s*intime)\s+india\b/i],
];
export const checkWebsite: NewFieldCheck = (url: string, ctx) => {
  const host = /^https:\/\/([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(\/|$)/i.exec(url)?.[1];
  if (!host) return [reject('company_website', 'NOT_HTTPS_URL', `${url} is not an https address`)];
  const ownSite = OWN_SITE_ISSUERS.some(([site, issuer]) => site.test(host) && issuer.test(ctx.companyName ?? ''));
  return NOT_A_COMPANY_HOST.test(host) && !ownSite ? [reject('company_website', 'NOT_THE_COMPANY_SITE', `${host} is an exchange, regulator, registrar or aggregator`)] : [];
};

export const checkEmployeeDiscount: NewFieldCheck = (v: number, ctx) =>
  ctx.priceMin != null && v >= ctx.priceMin ? [reject('employee_discount', 'DISCOUNT_NOT_BELOW_PRICE', `discount ${v} is not below the price ${ctx.priceMin}`)] : [];

export const checkCombinedRecord: NewFieldCheck = (v: { issues: number; closedBelow?: number | null }) =>
  (v.closedBelow ?? 0) > v.issues ? [reject('lead_managers_combined_record', 'CLOSED_BELOW_ABOVE_ISSUES', `closed below ${v.closedBelow} is above ${v.issues} issues`)] : [];

export const checkAnchor: NewFieldCheck = (rows: any[]) => {
  const pct = sum(rows.map((r) => r.percentOfIssue));
  // Each row is printed to two decimals, so the sum may round up by 0.005 a row.
  return pct > 100 + Math.max(0.05, rows.length * 0.005) + 1e-9 ? [reject('anchor_investors', 'ANCHOR_PCT_ABOVE_100', `percentages sum to ${pct}`)] : [];
};

export const checkSellingShareholders: NewFieldCheck = (rows: any[], ctx) => {
  const f = 'selling_shareholders';
  const out = duplicates(f, rows.map((r) => r.name));
  const total = sum(rows.map((r) => r.sharesOffered));
  if (ctx.ofsShares != null && total > ctx.ofsShares) out.push(reject(f, 'SELLERS_ABOVE_OFS', `sellers offer ${total}, above the OFS ${ctx.ofsShares}`));
  return out;
};

export const checkPriceBlock: NewFieldCheck = (v: Record<string, number | null | undefined>) => {
  const out: FieldRuleIssue[] = [];
  const order = (low: string, high: string) => {
    const a = v[low];
    const b = v[high];
    if (a != null && b != null && a > b) out.push(reject('price_block', 'LOW_ABOVE_HIGH', `${low} ${a} is above ${high} ${b}`));
  };
  order('dayLowPrice', 'dayHighPrice');
  order('sinceListingLowPrice', 'sinceListingHighPrice');
  order('sinceListingLowPrice', 'dayLowPrice');
  order('dayHighPrice', 'sinceListingHighPrice');
  return out;
};
