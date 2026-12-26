/**
 * OD-312: the one rule for why a field on the IPO page is blank. A reason is proven from stored evidence;
 * without proof it is UNCONFIRMED, which counts as our failure.
 * Pure and client-safe: the evidence is collected in lib/services/blank-reasons-read.ts.
 */

export type BlankReason =
  | 'NOT_ANNOUNCED_YET'
  | 'AWAITS_FINAL_PRICE'
  | 'AWAITS_FINAL_PROSPECTUS'
  | 'NO_FINAL_PROSPECTUS'
  | 'NO_OFFER_DOCUMENT'
  | 'NOT_APPLICABLE'
  | 'NOT_IN_FILING'
  | 'FILING_DISAGREES'
  | 'UNCONFIRMED';

export const BLANK_TEXT: Readonly<Record<BlankReason, string>> = {
  NOT_ANNOUNCED_YET: 'Not announced yet',
  AWAITS_FINAL_PRICE: 'Set once the final issue price is fixed',
  AWAITS_FINAL_PROSPECTUS: 'Awaiting the final prospectus',
  NO_FINAL_PROSPECTUS: 'We do not have the final prospectus yet',
  NO_OFFER_DOCUMENT: 'We do not have the offer document yet',
  NOT_APPLICABLE: 'Not applicable to this IPO',
  NOT_IN_FILING: 'Not stated in the offer document',
  FILING_DISAGREES: "The offer document's own figures do not agree",
  UNCONFIRMED: 'Not confirmed yet',
};

/** The event that creates a value. While it is provably in the future the value cannot exist. */
type Event = 'announcement' | 'bidding' | 'anchor' | 'listing';

export const BLANK_FIELDS = {
  'ipos.priceRangeMax': { label: 'Price band', event: 'announcement' },
  'ipos.lotSize': { label: 'Lot size', event: 'announcement' },
  'ipos.minInvestment': { label: 'Minimum investment', event: 'announcement' },
  'ipos.issueSize': { label: 'Issue size' },
  'ipos.marketCap': { label: 'Market cap', event: 'announcement' },
  'ipos.faceValue': { label: 'Face value' },
  'ipos.openDate': { label: 'Open date', event: 'announcement' },
  'ipos.closeDate': { label: 'Close date', event: 'announcement' },
  'ipos.allotmentDate': { label: 'Allotment date', event: 'announcement' },
  'ipo_details.initiationOfRefundsDate': { label: 'Refund date', event: 'announcement' },
  'ipo_details.creditOfSharesDate': { label: 'Shares credit date', event: 'announcement' },
  'ipos.listingDate': { label: 'Listing date', event: 'announcement' },
  'ipo_details.upiCutoffTime': { label: 'UPI cut-off time', event: 'announcement' },
  'ipos.listingExchanges': { label: 'Listing venue' },
  'ipos.isin': { label: 'ISIN' },
  'ipo_details.issueType': { label: 'Issue type' },
  'ipo_details.freshIssue': { label: 'Fresh issue' },
  'ipo_details.ofsIssue': { label: 'Offer for sale' },
  'ipo_details.employeeDiscount': { label: 'Employee discount' },
  'ipo_details.sharesPreIssue': { label: 'Shares before the issue' },
  'ipo_details.sharesPostIssue': { label: 'Shares after the issue' },
  'ipo_details.marketMakerName': { label: 'Market maker' },
  'ipo_details.marketMakerShares': { label: 'Market maker shares' },
  'ipos.companyDescription': { label: 'About the company' },
  'ipo_details.competitiveStrengths': { label: 'Competitive strengths' },
  reservation: { label: 'Reservation' },
  anchor: { label: 'Anchor investors', event: 'anchor' },
  subscription: { label: 'Subscription', event: 'bidding' },
  listingPrice: { label: 'Listing price', event: 'listing' },
  sellingShareholders: { label: 'Selling shareholders' },
  financials: { label: 'Company financials' },
  'financial_data.eps': { label: 'Earnings per share' },
  'financial_data.peRatio': { label: 'P/E ratio' },
  'financial_data.roe': { label: 'Return on equity' },
  'financial_data.roce': { label: 'Return on capital employed' },
  'financial_data.debtToEquity': { label: 'Debt to equity' },
  'financial_data.priceToBook': { label: 'Price to book' },
  'ipos.objectives': { label: 'Objects of the issue' },
  promoterHolding: { label: 'Promoter holding' },
  promoters: { label: 'Promoter names' },
  riskFactors: { label: 'Risk factors' },
  peers: { label: 'Peer companies' },
  'ipos.registrar': { label: 'Registrar' },
  'ipos.leadManagers': { label: 'Lead managers' },
  'ipo_details.companyAddress': { label: 'Company address' },
  'ipo_details.companyPhone': { label: 'Company phone' },
  'ipo_details.companyEmail': { label: 'Company email' },
} as const satisfies Record<string, { label: string; event?: Event }>;

export type BlankFieldKey = keyof typeof BLANK_FIELDS;
export type BlankReasons = Partial<Record<BlankFieldKey, BlankReason>> & {
  /** The offer document page behind a FILING_DISAGREES reason. */
  pages?: Partial<Record<BlankFieldKey, number>>;
  /** Promoter holding before the issue is shown; only the one after it is blank. */
  onlyAfterIssue?: boolean;
};

export interface BlankContext {
  status: string;
  /** IST calendar days, YYYY-MM-DD. */
  openDate: string | null;
  listingDate: string | null;
  todayIst: string;
  /** A price band advert, RHP or Prospectus is on file, so the terms have been announced. */
  offerTermsFiled: boolean;
  /** The IPO's type has no such field: it gets no reason and is never listed. */
  typeNotApplicable: ReadonlySet<string>;
  /** The stored facts prove there is nothing to show (a pure offer for sale has no fresh issue). */
  valueNotApplicable: ReadonlySet<string>;
  /** The current reader recorded that the offer document does not state it. */
  statedAbsent: ReadonlySet<string>;
  /** A check refused a value, or a source gave one: the value exists and we are not showing it. */
  unconfirmed: ReadonlySet<string>;
  /** The current reader found the offer document's figures disagreeing: field -> page. */
  filingDisagrees?: ReadonlyMap<string, number>;
  /** Why the promoter holding after the issue is blank, when stored evidence proves it. */
  holdingAfter?: BlankReason;
}

/** Bidding opens at most this many calendar days after the anchor day (weekend plus holidays). */
const ANCHOR_LEAD_DAYS = 5;

const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / 86_400_000);

function stillToCome(event: Event, c: BlankContext): boolean {
  const undated = c.status === 'UPCOMING' && !c.openDate;
  if (event === 'announcement') return undated && !c.offerTermsFiled;
  if (event === 'bidding') return undated || (c.openDate !== null && daysBetween(c.todayIst, c.openDate) > 0);
  if (event === 'anchor') return undated || (c.openDate !== null && daysBetween(c.todayIst, c.openDate) > ANCHOR_LEAD_DAYS);
  if (c.status === 'LISTED') return false;
  if (c.listingDate) return daysBetween(c.todayIst, c.listingDate) > 0;
  return c.status === 'UPCOMING' || c.status === 'OPEN';
}

function reasonFor(key: BlankFieldKey, c: BlankContext): BlankReason {
  if (c.unconfirmed.has(key)) return 'UNCONFIRMED';
  if (c.valueNotApplicable.has(key)) return 'NOT_APPLICABLE';
  if (c.filingDisagrees?.has(key)) return 'FILING_DISAGREES';
  const field: { label: string; event?: Event } = BLANK_FIELDS[key];
  if (field.event && stillToCome(field.event, c)) return 'NOT_ANNOUNCED_YET';
  return c.statedAbsent.has(key) ? 'NOT_IN_FILING' : 'UNCONFIRMED';
}

/** A reason for every listed field that has no value. A frozen (withdrawn or delisted) IPO gets none. */
export function blankReasons(hasValue: Partial<Record<BlankFieldKey, boolean>>, c: BlankContext): BlankReasons {
  if (c.status === 'WITHDRAWN' || c.status === 'DELISTED') return {};
  const out: BlankReasons = {};
  for (const [key, has] of Object.entries(hasValue) as [BlankFieldKey, boolean][]) {
    if (has || c.typeNotApplicable.has(key)) continue;
    out[key] = (key === 'promoterHolding' ? c.holdingAfter : undefined) ?? reasonFor(key, c);
    const page = c.filingDisagrees?.get(key);
    if (out[key] === 'FILING_DISAGREES' && page) out.pages = { ...out.pages, [key]: page };
  }
  return out;
}

const ORDER: readonly BlankReason[] = [
  'NOT_ANNOUNCED_YET',
  'AWAITS_FINAL_PRICE',
  'AWAITS_FINAL_PROSPECTUS',
  'NO_FINAL_PROSPECTUS',
  'NO_OFFER_DOCUMENT',
  'NOT_APPLICABLE',
  'NOT_IN_FILING',
  'FILING_DISAGREES',
  'UNCONFIRMED',
];

/** What the holding card prints in place of a blank figure: the same words as the page's list of blanks. */
export const holdingBlankText = (reasons: BlankReasons): string => BLANK_TEXT[reasons.promoterHolding ?? 'UNCONFIRMED'];

export interface BlankGroup {
  reason: BlankReason;
  text: string;
  labels: string[];
}

const CONTACT: readonly BlankFieldKey[] = ['ipo_details.companyAddress', 'ipo_details.companyPhone', 'ipo_details.companyEmail'];

/** A wholly blank section is named once: its fields with the same reason are not listed again. */
function labelsFor(keys: readonly BlankFieldKey[], reasons: BlankReasons, reason: BlankReason): string[] {
  const mine = keys.filter((k) => reasons[k] === reason);
  const wholeContact = CONTACT.every((k) => mine.includes(k));
  return mine.flatMap((k) => {
    if (reasons.financials === reason && k.startsWith('financial_data.')) return [];
    if (wholeContact && CONTACT.includes(k)) return k === CONTACT[0] ? ['Company contact details'] : [];
    // The only way the anchor book is not applicable.
    if (k === 'promoterHolding' && reasons.onlyAfterIssue) return ['Promoter holding after the issue'];
    if (k === 'anchor' && reason === 'NOT_APPLICABLE') return [`${BLANK_FIELDS[k].label} (a fixed-price issue has no anchor round)`];
    // The only way the objects are not applicable.
    if (k === 'ipos.objectives' && reason === 'NOT_APPLICABLE') {
      return [`${BLANK_FIELDS[k].label} (the company receives no money from this issue, so there are no objects to fund)`];
    }
    const page = reason === 'FILING_DISAGREES' ? reasons.pages?.[k] : undefined;
    return [page ? `${BLANK_FIELDS[k].label} (page ${page} of the offer document)` : BLANK_FIELDS[k].label];
  });
}

/** One group per reason, fields in page order; `shown` are fields that already say their reason in place. */
export function groupBlankReasons(reasons: BlankReasons, shown: ReadonlySet<string>): BlankGroup[] {
  const keys = (Object.keys(BLANK_FIELDS) as BlankFieldKey[]).filter((k) => reasons[k] && !shown.has(k));
  return ORDER.map((reason) => ({
    reason,
    text: BLANK_TEXT[reason],
    labels: labelsFor(keys, reasons, reason),
  })).filter((g) => g.labels.length > 0);
}
