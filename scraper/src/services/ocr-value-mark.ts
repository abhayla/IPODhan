/**
 * OD-97 (item 22, spec §2.2.1 OD-36 "Image-only pages go to OCR, marked"): where ONE
 * document read each value it produced, and the rule that an OCR-only value never
 * wins a disagreement against a text-page value.
 *
 * The extractor reports `ocr_pages` (the page indices whose text came from OCR) on
 * every current envelope, and each field's `page`. A column's mark is:
 *   - 'TEXT'  every extractor field behind the column was read off a text-layer page
 *             (or the document had no OCR'd page at all);
 *   - 'OCR'   every one was read off an OCR'd page (the value's only source is OCR);
 *   - 'MIXED' some of each, or a field with no page inside an OCR'd document.
 * An envelope without `ocr_pages` (written before the mark existed), or a column
 * with no mapped extractor field, has no mark (null): UNKNOWN. The rule fires
 * only between a known 'OCR' and a known 'TEXT' value; it never fires on MIXED or
 * unknown (OD-97 (b)).
 */

import { decidePlanRowSupersession, normalizeReceiptValue, type RuleDocumentRef } from '../../config/plan-supersession-rule.mjs';

export type OcrSourceText = 'TEXT' | 'OCR' | 'MIXED';

export interface OcrMark {
  sourceText: OcrSourceText;
  /** Lowest OCR page confidence behind an 'OCR' value; null otherwise. */
  confidence: number | null;
}

interface MarkableField {
  value: unknown;
  page?: number | null;
  /** PR #1460: every agreeing place a value was read from (the cover reader); each page counts. */
  pages?: number[] | null;
  ocr_confidence?: number | null;
}

export interface MarkableExtraction {
  ocr_pages?: number[] | null;
  fields: Record<string, MarkableField>;
}

/**
 * The extractor fields each receipted column is computed from, as read in
 * filing-persister.ts. F-241 (OD-91): the record covers every table the persister
 * writes, so every receipted column of every table is mapped; a receipt's mark is
 * never null for a current envelope (round 2 of #1515). Child rows whose source
 * depends on the row (an intermediary's role, an acquisition range's period) pass
 * their own fields to `fieldsMark` instead (`INTERMEDIARY_ROLE_FIELDS`,
 * `ACQUISITION_PERIOD_FIELDS`).
 */
const STATEMENT_SERIES: readonly string[] = ['revenue_by_fy', 'total_income_by_fy', 'ebitda_by_fy', 'pat_by_fy', 'net_worth_by_fy', 'eps_basic_by_fy', 'eps_diluted_by_fy', 'op_cash_flow_by_fy', 'dscr_by_fy', 'rent_by_fy'];

export const COLUMN_EXTRACTOR_FIELDS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  ipos: {
    issueSize: ['total_offer_amount_at_cap', 'fresh_issue_amount', 'ofs_amount_at_cap', 'ofs_amount'],
    priceRangeMin: ['price_band_floor'],
    priceRangeMax: ['price_band_cap'],
    lotSize: ['lot_size'],
    faceValue: ['face_value'],
    openDate: ['open_date'],
    closeDate: ['close_date'],
    allotmentDate: ['basis_of_allotment_date'],
    listingDate: ['listing_date'],
    companyDescription: ['business_description'],
    cin: ['cin'],
    isin: ['isin'],
    // Item 39 (OD-161 (b)): the walk reads this mark off the receipt; an OCR or MIXED cover read
    // never replaces a website's stored value, so the mark must be known, not null.
    leadManagers: ['lead_managers'],
    registrar: ['registrar_name'],
    companyWebsite: ['company_website'],
  },
  ipo_details: {
    basisOfAllotmentDate: ['basis_of_allotment_date'],
    initiationOfRefundsDate: ['refund_date'],
    creditOfSharesDate: ['credit_date'],
    upiCutoffTime: ['upi_cutoff_time'],
    designatedExchange: ['designated_stock_exchange'],
    complianceOfficer: ['compliance_officer'],
    complianceOfficerPhone: ['compliance_officer_phone'],
    complianceOfficerEmail: ['compliance_officer_email'],
    companyAddress: ['company_address'],
    companyCity: ['company_city'],
    companyState: ['company_state'],
    companyPincode: ['company_pincode'],
    companyPhone: ['company_phone'],
    companyEmail: ['company_email'],
    companyDescription: ['business_description'],
    faceValue: ['face_value'],
    lotMultiple: ['lot_multiple'],
    preIpoPlacement: ['pre_ipo_placement'],
    leadManagersCombinedRecord: ['brlm_combined_record'],
    allocationPct: ['qib_pct', 'nii_pct', 'retail_pct'],
    freshIssue: ['fresh_issue_amount', 'cover_fresh_shares'],
    ofsIssue: ['ofs_amount_at_cap', 'ofs_amount', 'ofs_shares', 'cover_ofs_shares', 'price_band_cap'],
    issueType: ['issue_price_type', 'book_building_regulation', 'price_band_floor', 'price_band_cap'],
    sebiRegulationCited: ['book_building_regulation'],
    bidWindows: ['bid_windows'],
    promoterSharesHeld: ['promoter_shares_held'],
    sharesPostIssue: ['post_offer_shares_at_cap'],
  },
  // ---- F-241: child tables and side writers (filing-persister.ts sections 3-10).
  // A row's identity columns (fiscalYear, basis) come from the series that produced the row.
  financial_statements: {
    fiscalYear: STATEMENT_SERIES,
    basis: ['financial_basis', ...STATEMENT_SERIES],
    unit: ['unit'],
    revenue: ['revenue_by_fy'],
    totalIncome: ['total_income_by_fy'],
    ebitda: ['ebitda_by_fy'],
    pat: ['pat_by_fy'],
    netWorth: ['net_worth_by_fy'],
    epsBasic: ['eps_basic_by_fy'],
    epsDiluted: ['eps_diluted_by_fy'],
    opCashFlow: ['op_cash_flow_by_fy'],
    dscr: ['dscr_by_fy'],
    rentExpense: ['rent_by_fy'],
  },
  ipo_valuation: {
    priceFloor: ['price_band_floor'],
    priceCap: ['price_band_cap'],
    sharesAtFloor: ['shares_at_floor'],
    sharesAtCap: ['shares_at_cap'],
    freshSharesAtFloor: ['shares_at_floor'],
    freshSharesAtCap: ['shares_at_cap', 'total_offer_shares_at_cap', 'offer_shares_fresh', 'offer_shares_total', 'ofs_stated_shares'],
    ofsShares: ['ofs_shares', 'total_offer_shares_at_cap', 'offer_shares_ofs', 'offer_shares_total', 'ofs_stated_shares'],
    totalSharesAtFloor: ['total_offer_shares_at_floor'],
    totalSharesAtCap: ['total_offer_shares_at_cap', 'offer_shares_total'],
    mcapAtFloor: ['market_cap_at_floor'],
    mcapAtCap: ['market_cap_at_cap'],
    peAtFloor: ['pe_at_floor'],
    peAtCap: ['pe_at_cap'],
    holdingPostPctAtFloor: ['promoter_group_holding_post_pct_at_floor'],
    holdingPostPctAtCap: ['promoter_group_holding_post_pct_at_cap'],
    ronwWeighted3y: ['weighted_average_ronw'],
    faceValueMultipleFloor: ['floor_multiple_of_face'],
    faceValueMultipleCap: ['cap_multiple_of_face'],
  },
  promoters: {
    name: ['promoter_names', 'promoter_name'],
    waca: ['promoter_selling_shareholders', 'promoter_waca'],
  },
  ipo_risk_factors: { heading: ['risk_factors'], body: ['risk_factors'], kpis: ['risk_factors'] },
  peer_companies: Object.fromEntries(
    ['companyName', 'isListed', 'peRatio', 'eps', 'dilutedEps', 'ronw', 'nav', 'pbvRatio'].map((c) => [c, ['peer_companies']])
  ),
  brlm_track_record: {
    brlmName: ['brlm_track_record'],
    asOfDate: ['rhp_filing_date'],
    issues3y: ['brlm_track_record'],
    closedBelowIssuePrice: ['brlm_track_record'],
  },
  documents: { filingDate: ['rhp_filing_date'] },
  financial_data: {
    ...Object.fromEntries(
      [2022, 2023, 2024].flatMap((fy) => [
        [`revenueFy${fy}`, ['revenue_by_fy']],
        [`profitFy${fy}`, ['pat_by_fy']],
        [`ebitdaFy${fy}`, ['ebitda_by_fy']],
        [`totalIncomeFy${fy}`, ['total_income_by_fy']],
      ])
    ),
    netWorth: ['net_worth_by_fy'],
    eps: ['eps_basic_by_fy'],
    ronw: ['ronw_by_fy'],
    currentRatio: ['current_ratio'],
    quickRatio: ['quick_ratio'],
    inventoryTurnover: ['inventory_turnover'],
    peRatio: ['pe_at_cap'],
    marketCap: ['market_cap_at_cap'],
    promoterHoldingPreIssue: ['promoter_group_holding_pre_pct'],
    promoterHoldingPostIssue: ['promoter_group_holding_post_pct'],
  },
};

/** ipo_intermediaries: every column of a row is read from the fields of that row's role. */
export const INTERMEDIARY_ROLE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  BRLM: ['lead_managers', 'lead_manager_sebi_reg'],
  REGISTRAR: ['registrar_name', 'registrar_sebi_reg', 'registrar_contact_person', 'registrar_phone', 'registrar_email'],
  SYNDICATE: ['syndicate_members'],
  SUB_SYNDICATE: ['syndicate_members'],
  SPONSOR_BANK: ['issue_banks'],
  ESCROW_BANK: ['issue_banks'],
  PUBLIC_ISSUE_BANK: ['issue_banks'],
};

/** promoter_acquisition_ranges: every column of a period's row is read from that period's two fields. */
export const ACQUISITION_PERIOD_FIELDS: Readonly<Record<string, readonly string[]>> = {
  '1Y': ['waca_last_1y', 'cap_multiple_last_1y'],
  '18M': ['waca_last_18m', 'cap_multiple_last_18m'],
  '3Y': ['waca_last_3y', 'cap_multiple_last_3y'],
};

/** The mark of a value built from `names`, or null when it is unknown. */
export function fieldsMark(extraction: MarkableExtraction, names: readonly string[]): OcrMark | null {
  if (!Array.isArray(extraction.ocr_pages)) return null;
  const ocrPages = new Set(extraction.ocr_pages);
  let ocr = 0;
  let text = 0;
  let unplaced = 0;
  let lowest: number | null = null;
  for (const name of names) {
    const f = extraction.fields?.[name];
    if (!f || f.value === null || f.value === undefined) continue;
    const listed = Array.isArray(f.pages) ? f.pages.filter((p): p is number => typeof p === 'number') : [];
    const pages: Array<number | null> = listed.length > 0 ? listed : [typeof f.page === 'number' ? f.page : null];
    for (const page of pages) {
      if (page === null) {
        if (ocrPages.size === 0) text += 1;
        else unplaced += 1;
      } else if (ocrPages.has(page)) {
        ocr += 1;
        const c = typeof f.ocr_confidence === 'number' ? f.ocr_confidence : null;
        if (c !== null) lowest = lowest === null ? c : Math.min(lowest, c);
      } else {
        text += 1;
      }
    }
  }
  if (ocr + text + unplaced === 0) return null;
  if (unplaced === 0 && ocr === 0) return { sourceText: 'TEXT', confidence: null };
  if (unplaced === 0 && text === 0) return { sourceText: 'OCR', confidence: lowest };
  return { sourceText: 'MIXED', confidence: null };
}

/** The mark of one receipted column, or null when it is unknown. */
export function columnMark(extraction: MarkableExtraction, tableName: string, column: string): OcrMark | null {
  const names = COLUMN_EXTRACTOR_FIELDS[tableName]?.[column];
  return names ? fieldsMark(extraction, names) : null;
}

/**
 * The document-wide mark for a value the column map does not cover: a document
 * with no OCR'd page read everything from its text layer; otherwise unknown.
 */
export function documentMark(extraction: MarkableExtraction): OcrMark | null {
  return Array.isArray(extraction.ocr_pages) && extraction.ocr_pages.length === 0
    ? { sourceText: 'TEXT', confidence: null }
    : null;
}

/**
 * OD-97 (c): in a disagreement between two offer-document values for the same
 * field, a known OCR-only incoming value loses to a stored value that a
 * text-page read supports. `storedNormalized` and `incomingNormalized` are
 * receipt-normalised; `textValues` are the normalised values this IPO's
 * documents read from a text layer for the field. Never fires on an identical
 * value (OD-73 no-op), on a missing stored value, or on an unknown/MIXED mark.
 */
export function ocrValueLoses(args: {
  incomingMark: OcrMark | null;
  incomingNormalized: string | null;
  storedNormalized: string | null;
  textValues: readonly string[];
}): boolean {
  if (args.incomingMark?.sourceText !== 'OCR') return false;
  if (args.storedNormalized === null || args.incomingNormalized === null) return false;
  if (args.storedNormalized === args.incomingNormalized) return false;
  return args.textValues.includes(args.storedNormalized);
}

/**
 * OD-161(b) (E-ocr-date): the website and exchange sources whose stored value a document replaces only when it
 * is read from a text page. One list for the persister, the field walk and the repair, so they cannot disagree.
 */
export const WEBSITE_OWNER_SOURCES: ReadonlySet<string> = new Set([
  'NSE',
  'BSE',
  'CHITTORGARH',
  'MONEYCONTROL',
  'INVESTORGAIN_GMP',
  'API_FALLBACK',
]);

/**
 * OD-161(b): a document value read by OCR (or mixed text and OCR) never replaces a stored value that a website
 * or exchange source owns; the difference goes to the admin list. The ONE decision, called by the filing
 * persister (a document door), the field walk and the stored-row repair.
 *
 * Fires only on a different value against a non-null stored value of a website owner, or (OD-224, `unownedHolds`,
 * the persister) of no recorded owner. A text mark, an ADMIN or DRHP owner, a blank stored value (F-240 is the walk's
 * own rule), an identical value (OD-73) never fire.
 * `unknownMarkHolds`: the walk holds a value whose mark is unknown (fail closed, OD-97); the persister keeps
 * its older behaviour for an envelope with no mark.
 */
export function ocrValueKeepsWebsiteOwner(args: {
  incomingMark: OcrMark | null;
  ownerSource: string | null;
  storedNormalized: string | null;
  incomingNormalized: string | null;
  unknownMarkHolds?: boolean;
  /**
   * OD-224: a stored value with NO provenance row has no known writer, so an OCR value never replaces it either
   * (fail closed: when unsure, keep what readers see). The persister passes true; the walk keeps its own rule.
   */
  unownedHolds?: boolean;
}): boolean {
  if (args.storedNormalized === null || args.incomingNormalized === null) return false;
  if (args.ownerSource === null) {
    if (!args.unownedHolds) return false;
  } else if (!WEBSITE_OWNER_SOURCES.has(args.ownerSource)) return false;
  if (args.storedNormalized === args.incomingNormalized) return false;
  const kind = args.incomingMark?.sourceText ?? null;
  if (kind === 'OCR' || kind === 'MIXED') return true;
  return kind === null && args.unknownMarkHolds === true;
}

/**
 * OD-307 (F-240 at the filing persister): an OCR-only or MIXED value is not written into an EMPTY column unless
 * the IPO's best text-page read prints the same value. "Best" = the text reads no other text read supersedes
 * (the plan-row comparator), so an older draft never proves a figure a later document prints differently.
 * A text or unknown mark never fires (OD-97(b)).
 */
export function ocrValueStaysBlank(args: {
  incomingMark: OcrMark | null;
  incomingNormalized: string | null;
  textReceipts: readonly TextReceipt[];
  family: readonly string[];
  fixedPrice: boolean;
}): boolean {
  const kind = args.incomingMark?.sourceText;
  if (kind !== 'OCR' && kind !== 'MIXED') return false;
  if (args.incomingNormalized === null) return false;
  const best = bestTextReceipts(args.textReceipts, { family: args.family, fixedPrice: args.fixedPrice });
  return best.length === 0 || best.some((r) => normalizeReceiptValue(r.value) !== args.incomingNormalized);
}

/** The text reads no other text read supersedes under the plan-row comparator. */
function bestTextReceipts(
  receipts: readonly TextReceipt[],
  opts: { family: readonly string[]; fixedPrice: boolean }
): TextReceipt[] {
  return receipts.filter((r) => !receipts.some((o) => o !== r && decidePlanRowSupersession(r.document, o.document, opts).supersede));
}

const OFFER_DOCUMENT_TYPES: ReadonlySet<string> = new Set(['RHP', 'PROSPECTUS']);
/** A market cap is printed to two decimals of the document's unit. */
const PRINTED_HALF_STEP = 0.005;

export interface PostIssueShareProof {
  /** Shares after the issue as the OCR page reads them. */
  sharesPostIssue: number;
  /** The upper price the IPO row holds, and the one the OCR document itself prints. */
  priceCap: number | null;
  documentPriceCap: number | null;
  /** The market cap the OCR document prints, in rupees, and one unit of the document in rupees. */
  printedMarketCapRupees: number | null;
  rupeesPerDocumentUnit: number | null;
  preIssueReceipts: readonly TextReceipt[];
  freshIssueReceipts: readonly TextReceipt[];
  preIssueFamily: readonly string[];
  freshIssueFamily: readonly string[];
  fixedPrice: boolean;
}

/**
 * OD-383: an OCR-read share count after the issue is proven, to the single share, by the offer document's
 * text-layer count before the issue plus its fresh issue amount at the upper price, and by the printed
 * market cap. Any missing input or any difference answers false, so OD-307 keeps holding the value.
 */
export function ocrPostIssueSharesProven(args: PostIssueShareProof): boolean {
  const { sharesPostIssue, priceCap, documentPriceCap, printedMarketCapRupees, rupeesPerDocumentUnit } = args;
  if (priceCap === null || !(priceCap > 0) || documentPriceCap !== priceCap) return false;
  if (printedMarketCapRupees === null || rupeesPerDocumentUnit === null) return false;
  if (Math.abs(sharesPostIssue * priceCap - printedMarketCapRupees) > PRINTED_HALF_STEP * rupeesPerDocumentUnit) return false;
  const agreed = (receipts: readonly TextReceipt[], family: readonly string[]): number | null => {
    const offer = receipts.filter((r) => OFFER_DOCUMENT_TYPES.has(r.document.docType));
    const values = new Set(bestTextReceipts(offer, { family, fixedPrice: args.fixedPrice }).map((r) => Number(r.value)));
    const [only] = [...values];
    return values.size === 1 && only > 0 ? only : null;
  };
  const before = agreed(args.preIssueReceipts, args.preIssueFamily);
  const freshRupees = agreed(args.freshIssueReceipts, args.freshIssueFamily);
  if (before === null || freshRupees === null) return false;
  return before + Math.floor(freshRupees / priceCap) === sharesPostIssue;
}

/** One text-layer receipt for a field, with the document that wrote it. */
export interface TextReceipt {
  value: string;
  /** `id` for the plan-row rule, `documentId` (the same id) for the document-order rule. */
  document: RuleDocumentRef & { documentId: string };
}

/**
 * OD-97: the text-layer values that may outvote an OCR-only value — only those read from a
 * document of the SAME OR BETTER rank for the field than the OCR value's own document. A text
 * read of an older or lower-ranked document (a DRHP when the RHP is the OCR source; an earlier
 * filing of the same type) never beats the better document (OD-30, §1 `DOC` "best available
 * type"). Rank is the ONE plan-row supersession rule (`decidePlanRowSupersession`, the same
 * comparator the DOC fetcher and the PULL-FROZEN audit use): a text document counts unless the
 * OCR document supersedes it. An unordered pair (same type, a missing filing_date) is not a
 * supersession, so the text read counts and the stored value is kept (the rule's own "keeping a
 * value beats guessing").
 */
export function textValuesAtOrAboveRank(
  receipts: readonly TextReceipt[],
  ocrDocument: RuleDocumentRef,
  opts: { family: readonly string[]; fixedPrice: boolean }
): string[] {
  const out: string[] = [];
  for (const r of receipts) {
    if (decidePlanRowSupersession(r.document, ocrDocument, opts).supersede) continue;
    const v = normalizeReceiptValue(r.value);
    if (v !== null && !out.includes(v)) out.push(v);
  }
  return out;
}
