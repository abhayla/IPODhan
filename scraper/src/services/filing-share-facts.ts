/**
 * Document reading PR 3a: the share counts of an offer document's "The Issue" table and the cover's
 * employee discount (scripts/issue_share_facts.py), judged by the new-field gate. Pure.
 *
 * Each group writes only while its switch is on (`switchOn`, OD-302). A value read off a scanned page is never used: one misread digit in a share count
 * is a wrong figure on the page.
 */
import { gateNewFields, type FieldCell, type NewFieldContext } from '@ipodhan/shared/write-path';
import { switchOn } from '@ipodhan/shared/utils/slot-switches';
import type { ExtractedField } from './filing-persister';

export const SHARE_FACT_SWITCHES = {
  marketMaker: 'ENABLE_DOC_MARKET_MAKER_SHARES',
  employeeDiscount: 'ENABLE_DOC_EMPLOYEE_DISCOUNT',
  shareCounts: 'ENABLE_DOC_SHARE_COUNTS',
  reservation: 'ENABLE_DOC_RESERVATION',
  issueSizeShares: 'ENABLE_DOC_ISSUE_SIZE_SHARES',
} as const;
export type ShareFactSwitches = Record<keyof typeof SHARE_FACT_SWITCHES, boolean>;

export const shareFactSwitches = (env: NodeJS.ProcessEnv = process.env): ShareFactSwitches =>
  Object.fromEntries(
    Object.entries(SHARE_FACT_SWITCHES).map(([key, name]) => [key, switchOn(name, env)])
  ) as ShareFactSwitches;

export interface ReservationRow {
  category: string;
  shares: number;
}

export interface ShareFacts {
  /** ipo_details columns. */
  details: Record<string, number>;
  /** Columns an exchange reading outranks (spec row 23 and the market-maker fill): never overwritten. */
  fillOnly: string[];
  /** ipo_reservation rows; empty when the categories are not all proven. */
  reservation: ReservationRow[];
  /** ipo_valuation share counts, used only where the document's other readers gave none. */
  valuation: Record<string, number>;
  refused: string[];
  /** The category rows print [●] in place of their counts (`rsv_qib` and `rsv_nii` both say so). */
  countsPrintedBlank: boolean;
}

const RESERVATION: ReadonlyArray<[field: string, category: string]> = [
  ['rsv_qib', 'QIB'],
  ['rsv_anchor', 'ANCHOR'],
  ['rsv_net_qib', 'QIB_EX_ANCHOR'],
  ['rsv_nii', 'NII'],
  ['rsv_bnii', 'BNII'],
  ['rsv_snii', 'SNII'],
  ['rsv_retail', 'RETAIL'],
  ['rsv_employee', 'EMPLOYEE'],
  ['market_maker_shares', 'MARKET_MAKER'],
];
// No anchor column: the page lists it beside QIB, which already contains it, and would count it twice.
const OFFERED_COLUMNS: ReadonlyArray<[category: string, column: string]> = [
  ['QIB', 'qibSharesOffered'],
  ['NII', 'niiSharesOffered'],
  ['RETAIL', 'retailSharesOffered'],
  ['EMPLOYEE', 'employeeSharesOffered'],
];

export interface ShareFactsInput {
  fields: Readonly<Record<string, ExtractedField>>;
  docType: 'RHP' | 'DRHP' | 'PROSPECTUS' | 'PRICE_BAND_AD';
  context: NewFieldContext;
  switches: ShareFactSwitches;
  today: string;
}

export const COUNTS_PRINTED_BLANK_REASON = 'category_counts_printed_blank';

export function shareFactsFromExtraction(input: ShareFactsInput): ShareFacts {
  const out: ShareFacts = { details: {}, fillOnly: [], reservation: [], valuation: {}, refused: [], countsPrintedBlank: false };
  // A price band advert answers one of these facts: the employee discount. It is a scanned newspaper page,
  // so its OCR read is taken; the extractor has already dropped a low-confidence one.
  const advert = input.docType === 'PRICE_BAND_AD';
  const fields = advert ? { employee_discount: input.fields.employee_discount } : input.fields;
  const read = (name: string): { value: number; quote: string; page: number } | null => {
    const f = fields[name] as (ExtractedField & { quote?: unknown }) | undefined;
    if (!f?.check?.passed || typeof f.value !== 'number' || typeof f.page !== 'number' || typeof f.quote !== 'string') return null;
    if (!advert && f.source_text && f.source_text !== 'TEXT') return null;
    // The extractor counts pages from 0; an advert's figures sit on its first page, and a cell needs a page number.
    return { value: f.value, quote: f.quote, page: advert ? f.page + 1 : f.page };
  };

  // A statement about the offer document itself, so a draft is not taken as one: its dots are expected.
  out.countsPrintedBlank =
    input.switches.reservation &&
    input.docType !== 'DRHP' &&
    ['rsv_qib', 'rsv_nii'].every((name) => fields[name]?.check?.detail === COUNTS_PRINTED_BLANK_REASON);

  const total = read('offer_shares_total');
  const fresh = read('offer_shares_fresh');
  const ofs = read('offer_shares_ofs');
  const rows = RESERVATION.flatMap(([field, category]) => {
    const cell = read(field);
    return cell ? [{ category, shares: cell.value, quote: cell.quote, page: cell.page }] : [];
  });
  const has = (category: string) => rows.some((r) => r.category === category);

  const cells: Record<string, FieldCell> = {};
  const scalar = (key: string, name: string) => {
    const cell = read(name);
    if (cell) cells[key] = { status: 'STATED', value: cell.value, quote: cell.quote, page: cell.page };
  };
  scalar('market_maker_shares', 'market_maker_shares');
  scalar('employee_discount', 'employee_discount');
  scalar('shares_pre_issue', 'shares_pre_issue');
  scalar('shares_post_issue', 'shares_post_issue');
  // A fixed-price issue has no institutional category: its two categories are kept only when there is an
  // offer total for the gate to add them up to.
  if (has('NII') && has('RETAIL') && (has('QIB') || total)) cells.reservation = { status: 'STATED', items: rows };
  if (total) {
    // An unprinted part is left out: a null would be read as zero shares.
    const size = { total: total.value, ...(fresh && { fresh: fresh.value }), ...(ofs && { ofs: ofs.value }) };
    const quote = [total, fresh, ofs].flatMap((c) => (c ? [c.quote] : [])).join(' / ');
    cells.issue_size_shares = { status: 'STATED', value: size, quote, page: total.page };
  }
  if (Object.keys(cells).length === 0) return out;

  const verdicts = gateNewFields({
    door: 'filing-share-facts',
    source: input.docType,
    cells,
    context: { ...input.context, offerShares: total?.value ?? null, freshShares: fresh?.value ?? (total && ofs ? total.value - ofs.value : null) },
    today: input.today,
  });
  const passed = (key: string): boolean => {
    const verdict = verdicts[key];
    if (!verdict) return false;
    if (!verdict.ok) out.refused.push(`${key}: ${verdict.issues.map((i) => i.message).join('; ')}`);
    return verdict.ok;
  };
  const detail = (key: string, column: string) => {
    if (passed(key)) out.details[column] = cells[key].value as number;
  };

  const on = input.switches;
  // A draft's counts are tentative: they must never replace a later document's or a website's figure.
  const draft = input.docType === 'DRHP';
  if (on.marketMaker) {
    detail('market_maker_shares', 'marketMakerShares');
    out.fillOnly.push('marketMakerShares');
  }
  if (on.employeeDiscount) {
    // SEBI ICDR caps the discount at a tenth of the price; a larger figure is a rupee sign read as a digit.
    const price = input.context.priceMax ?? input.context.priceMin;
    const read = cells.employee_discount;
    // An advert's figure is an OCR read: with no price to hold it against it stays unknown.
    if (advert && read && read.value > 0 && !price) out.refused.push(`employee_discount: ${read.value} has no price to check it against`);
    else if (read && price && Number(read.value) > price / 10) out.refused.push(`employee_discount: ${read.value} is above a tenth of the price ${price}`);
    // A printed "no discount" has no figure for the quote check to find; the reader takes only that sentence.
    else if (advert && read?.value === 0) out.details.employeeDiscount = 0;
    else detail('employee_discount', 'employeeDiscount');
    out.fillOnly.push('employeeDiscount');
  }
  if (on.shareCounts && !draft) {
    detail('shares_pre_issue', 'sharesPreIssue');
    detail('shares_post_issue', 'sharesPostIssue');
    // The reader keeps the printed row only when it is the offer less the reservations the table prints.
    const net = read('net_offer_shares');
    if (net && total && net.value <= total.value) out.details.netOfferShares = net.value;
  }
  if (on.reservation && passed('reservation')) {
    out.reservation = rows.map(({ category, shares }) => ({ category, shares }));
    for (const [category, column] of OFFERED_COLUMNS) {
      const row = rows.find((r) => r.category === category);
      if (row) out.details[column] = row.shares;
    }
  }
  if (on.issueSizeShares && !draft && passed('issue_size_shares')) {
    out.valuation.totalSharesAtCap = total!.value;
    if (ofs) out.valuation.ofsShares = ofs.value;
    if (fresh) out.valuation.freshSharesAtCap = fresh.value;
  }
  return out;
}

/**
 * Fills the fresh, offer-for-sale and total share counts of one valuation row from what the filing
 * itself proves (D105): a stated offer-for-sale sentence, its own "no offer for sale", and
 * fresh + offer for sale = total. A count already read is never replaced, and nothing comes from a
 * scanned page. "None" is answered only while nothing states an offer for sale (`offerForSaleRupees`
 * is the amount the document or the stored record gives).
 */
export function completeShareSplit(
  valuation: Record<string, unknown>,
  fields: Readonly<Record<string, ExtractedField>>,
  offerForSaleRupees: number | null = null
): void {
  const count = (key: string): number | null => (typeof valuation[key] === 'number' ? (valuation[key] as number) : null);
  const scanned = (f: ExtractedField | undefined) => Boolean(f?.source_text && f.source_text !== 'TEXT');
  const printed = (name: string): number | null => {
    const f = fields[name];
    return f?.check?.passed && !scanned(f) && typeof f.value === 'number' ? f.value : null;
  };
  const total = count('totalSharesAtCap');
  const statedShares = printed('ofs_stated_shares');
  const sellers = fields.selling_shareholders as ExtractedField | undefined;
  const offerForSaleRead =
    (count('ofsShares') ?? 0) > 0 || statedShares !== null || printed('ofs_stated_amount_rupees') !== null || (offerForSaleRupees ?? 0) > 0;
  if ((sellers?.check as { detail?: unknown } | undefined)?.detail === 'no_offer_for_sale' && !scanned(sellers) && !offerForSaleRead) {
    if (count('freshSharesAtCap') === null || count('freshSharesAtCap') === total) {
      valuation.ofsShares = 0;
      if (total !== null) valuation.freshSharesAtCap = total;
    }
    return;
  }
  if (count('ofsShares') === null && statedShares !== null) {
    const known = (count('freshSharesAtCap') ?? 0) + statedShares;
    if (total === null || known <= total) valuation.ofsShares = statedShares;
  }
  // Nothing is worked out from a count a scanned page gave.
  if (['total_offer_shares_at_cap', 'shares_at_cap', 'offer_shares_total', 'ofs_shares'].some((n) => scanned(fields[n]))) return;
  const fresh = count('freshSharesAtCap');
  const ofs = count('ofsShares');
  if (total !== null && ofs !== null && fresh === null && ofs <= total) valuation.freshSharesAtCap = total - ofs;
  if (total !== null && fresh !== null && ofs === null && fresh <= total) valuation.ofsShares = total - fresh;
  if (total === null && fresh !== null && ofs !== null) valuation.totalSharesAtCap = fresh + ofs;
}
