import { z } from 'zod';
import * as check from './new-field-checks';
import type { NewFieldCheck } from './new-field-checks';
import type { FieldGroup } from './rank-rules/rank-rule-types';
import type { SourceType } from './source-row';

// The one list of the new IPO page fields (spec "Write path spec: new IPO page fields", D51-D62).
// Each entry names where the value is stored, its contract (D55), its write check (D53) and its
// rank row (D52: a field group of the rank table, narrowed to the sources that may claim it).
// A new page field is added here first; new-field-registry.test.ts fails for one that is not.

const numeric = z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/).transform(Number)]);
const amount = numeric.pipe(z.number().nonnegative());
const count = numeric.pipe(z.number().int().nonnegative());
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const name = z.string().trim().min(2).max(255);
const opt = <T extends z.ZodType>(s: T) => s.nullable().optional();

const EXCHANGES: SourceType[] = ['NSE', 'BSE'];
// D52: document-only fields. Never an exchange page. D94 adds Chittorgarh as the last source of their figures,
// through the checked fill only (`checkedFillOnly`); written text stays without it.
const DOCUMENTS: SourceType[] = ['RHP', 'DRHP', 'CORRIGENDUM', 'ADDENDUM', 'PROSPECTUS'];
const EXCHANGE_THEN_DOCS: SourceType[] = [...EXCHANGES, ...DOCUMENTS];
const DOCUMENTS_THEN_CG: SourceType[] = [...DOCUMENTS, 'CHITTORGARH'];
const EXCHANGE_DOCS_THEN_CG: SourceType[] = [...EXCHANGE_THEN_DOCS, 'CHITTORGARH'];
/** A field with all of these moves with its linked group (D16); a narrowed one is decided alone. */
export const ANY_SOURCE: readonly SourceType[] = [...EXCHANGES, 'ADVERT', ...DOCUMENTS, 'ANCHOR_REPORT', 'CHITTORGARH'];

export interface NewFieldSpec {
  key: string;
  /** Row numbers of the spec table this entry carries. */
  specRows: readonly number[];
  shape: 'scalar' | 'list';
  /** table -> columns that hold it (database column names). */
  storage: Readonly<Record<string, readonly string[]>>;
  /** Property names a write door passes for it. */
  doorKeys: readonly string[];
  /** The value (scalar) or one item (list). */
  schema: z.ZodType;
  /** List items only: keys whose value must be printed in the item's quote (D36 r3). */
  quotedKeys?: readonly string[];
  group: FieldGroup;
  sources: readonly SourceType[];
  /** Spec row 14: the documents outrank the exchange pages for this field. */
  exchangesAfterDocuments?: boolean;
  /** D94: Chittorgarh ranks for this figure, but only the checked blank fill may write it; every other door refuses. */
  checkedFillOnly?: boolean;
  check: NewFieldCheck;
}

const entry = (e: NewFieldSpec): NewFieldSpec => e;

export const NEW_FIELDS: readonly NewFieldSpec[] = [
  entry({
    key: 'subscription', specRows: [1, 24], shape: 'list', group: 'other', sources: [...EXCHANGES, 'CHITTORGARH'],
    storage: { subscriptions: ['qib_shares_bid', 'nii_shares_bid', 'b_nii_shares_bid', 's_nii_shares_bid', 'retail_shares_bid', 'employee_shares_bid', 'qib_shares_offered', 'nii_shares_offered', 'b_nii_shares_offered', 's_nii_shares_offered', 'retail_shares_offered', 'employee_shares_offered', 'retail_applications', 'b_nii_applications', 's_nii_applications'] },
    doorKeys: ['subscription'],
    schema: z.object({ category: z.enum(['QIB', 'NII', 'BNII', 'SNII', 'RETAIL', 'EMPLOYEE', 'TOTAL']), times: amount, sharesBid: opt(count), sharesOffered: opt(count), applications: opt(count) }),
    check: check.checkSubscription,
  }),
  entry({
    key: 'refund_date', specRows: [2], shape: 'scalar', group: 'date', sources: ANY_SOURCE,
    storage: { ipo_details: ['initiation_of_refunds_date', 'refund_date_is_actual'] },
    doorKeys: ['initiationOfRefundsDate'], schema: day, check: check.checkRefundDate,
  }),
  entry({
    key: 'credit_date', specRows: [2], shape: 'scalar', group: 'date', sources: ANY_SOURCE,
    storage: { ipo_details: ['credit_of_shares_date', 'credit_date_is_actual'] },
    doorKeys: ['creditOfSharesDate'], schema: day, check: check.checkCreditDate,
  }),
  entry({
    key: 'reservation', specRows: [3], shape: 'list', group: 'size', sources: DOCUMENTS_THEN_CG, checkedFillOnly: true,
    storage: { ipo_reservation: ['category', 'shares', 'pct_net_offer', 'pct_total_issue', 'max_allottees'] },
    doorKeys: ['reservation'],
    schema: z.object({ category: z.enum(['QIB', 'ANCHOR', 'QIB_EX_ANCHOR', 'NII', 'BNII', 'SNII', 'RETAIL', 'EMPLOYEE', 'SHAREHOLDER', 'MARKET_MAKER']), shares: opt(count), pctNetOffer: opt(amount), pctTotalIssue: opt(amount), maxAllottees: opt(count) }),
    quotedKeys: ['shares'], check: check.checkReservation,
  }),
  entry({
    key: 'company_description', specRows: [4], shape: 'scalar', group: 'other', sources: DOCUMENTS,
    storage: { ipos: ['company_description'], ipo_details: ['company_description'] },
    doorKeys: ['companyDescription'], schema: z.string().trim().min(40).max(5000), check: check.noCrossCheck,
  }),
  entry({
    key: 'financials', specRows: [5, 7], shape: 'list', group: 'other', sources: DOCUMENTS_THEN_CG, checkedFillOnly: true,
    storage: { financial_statements: ['fiscal_year', 'basis', 'is_consolidated', 'unit', 'period_end', 'revenue', 'total_income', 'ebitda', 'pat', 'net_worth', 'total_assets', 'total_borrowing', 'total_liabilities', 'reserves', 'eps_basic', 'eps_diluted', 'nav', 'ronw', 'debt_to_equity', 'roce', 'roe'] },
    doorKeys: ['financialStatements'],
    schema: z.object({
      fiscalYear: count, basis: z.enum(['RESTATED', 'STANDALONE']), isConsolidated: opt(z.boolean()), unit: z.enum(['ABSOLUTE', 'THOUSAND', 'MILLION', 'LAKH', 'CRORE']), periodEnd: opt(day),
      revenue: opt(numeric), totalIncome: opt(numeric), ebitda: opt(numeric), pat: opt(numeric), netWorth: opt(numeric), totalAssets: opt(amount),
      totalBorrowing: opt(amount), totalLiabilities: opt(amount), reserves: opt(numeric), epsBasic: opt(numeric), epsDiluted: opt(numeric), nav: opt(numeric), ronw: opt(numeric), roe: opt(numeric), roce: opt(numeric), debtToEquity: opt(numeric), weightedShares: opt(count),
    }),
    quotedKeys: ['revenue', 'totalIncome', 'ebitda', 'pat', 'netWorth', 'totalAssets', 'totalBorrowing', 'totalLiabilities', 'reserves', 'epsBasic', 'epsDiluted', 'nav', 'ronw', 'roe', 'roce', 'debtToEquity'],
    check: check.checkFinancials,
  }),
  entry({
    key: 'objectives', specRows: [6], shape: 'list', group: 'other', sources: DOCUMENTS_THEN_CG, checkedFillOnly: true,
    storage: { ipos: ['objectives'] }, doorKeys: ['objectives'],
    schema: z.object({ sno: count, description: z.string().trim().min(3).max(1000), amount: amount.nullable() }),
    // The amount is stored in crore; the quote shows it in the table's own unit.
    quotedKeys: ['printedAmount'], check: check.checkObjectives,
  }),
  entry({
    key: 'shareholding', specRows: [8], shape: 'list', group: 'other', sources: DOCUMENTS_THEN_CG, checkedFillOnly: true,
    storage: { ipo_shareholding: ['holder_class', 'shares_pre', 'pct_pre', 'shares_post', 'pct_post'] }, doorKeys: ['shareholding'],
    schema: z.object({ holderClass: name, sharesPre: opt(count), pctPre: opt(amount), sharesPost: opt(count), pctPost: opt(amount) }),
    quotedKeys: ['sharesPre', 'pctPre', 'sharesPost', 'pctPost'], check: check.checkShareholding,
  }),
  entry({
    key: 'shares_pre_issue', specRows: [9], shape: 'scalar', group: 'size', sources: DOCUMENTS_THEN_CG, checkedFillOnly: true,
    storage: { ipo_details: ['shares_pre_issue'] }, doorKeys: ['sharesPreIssue'], schema: count, check: check.noCrossCheck,
  }),
  entry({
    key: 'shares_post_issue', specRows: [9], shape: 'scalar', group: 'size', sources: DOCUMENTS_THEN_CG, checkedFillOnly: true,
    storage: { ipo_details: ['shares_post_issue'] }, doorKeys: ['sharesPostIssue'], schema: count, check: check.checkSharesPostIssue,
  }),
  // OD-351: the net offer the document prints. Only a document states it; its reader proves it against the offer total.
  entry({
    key: 'net_offer_shares', specRows: [10], shape: 'scalar', group: 'size', sources: DOCUMENTS,
    storage: { ipo_details: ['net_offer_shares'] }, doorKeys: ['netOfferShares'], schema: count, check: check.noCrossCheck,
  }),
  entry({
    key: 'issue_size_shares', specRows: [10], shape: 'scalar', group: 'size', sources: ANY_SOURCE,
    // Already stored by pricing event; no second home.
    storage: { ipo_valuation: ['total_shares_at_cap', 'fresh_shares_at_cap', 'ofs_shares'] }, doorKeys: ['issueSizeShares'],
    schema: z.object({ total: opt(count), fresh: opt(count), ofs: opt(count) }), check: check.checkIssueSizeShares,
  }),
  entry({
    key: 'kpis', specRows: [11], shape: 'list', group: 'other', sources: DOCUMENTS_THEN_CG, checkedFillOnly: true,
    storage: { ipo_kpis: ['name', 'period_label', 'period_end', 'value', 'unit'] }, doorKeys: ['kpis'],
    schema: z.object({ name, periodLabel: z.string().min(2).max(20), periodEnd: opt(day), value: numeric, unit: z.enum(['PERCENT', 'TIMES', 'RUPEES', 'CRORE', 'LAKH', 'NUMBER']) }),
    quotedKeys: ['value'], check: check.checkKpis,
  }),
  entry({
    key: 'peers', specRows: [12], shape: 'list', group: 'other', sources: DOCUMENTS,
    storage: { peer_companies: ['company_name', 'price', 'eps', 'pe_ratio', 'ronw', 'nav', 'face_value', 'as_of_date'] }, doorKeys: ['peerCompanies'],
    schema: z.object({ companyName: name, price: opt(amount), eps: opt(numeric), peRatio: opt(numeric), ronw: opt(numeric), nav: opt(numeric), faceValue: opt(amount), asOfDate: opt(day) }),
    quotedKeys: ['price', 'eps', 'peRatio', 'ronw', 'nav'], check: check.checkPeers,
  }),
  entry({
    key: 'market_maker_name', specRows: [13], shape: 'scalar', group: 'other', sources: EXCHANGE_DOCS_THEN_CG, checkedFillOnly: true,
    storage: { ipo_details: ['market_maker_name'] }, doorKeys: ['marketMakerName'], schema: name, check: check.checkMarketMakerName,
  }),
  entry({
    key: 'market_maker_shares', specRows: [13], shape: 'scalar', group: 'other', sources: EXCHANGE_DOCS_THEN_CG, checkedFillOnly: true,
    storage: { ipo_details: ['market_maker_shares'] }, doorKeys: ['marketMakerShares'], schema: count, check: check.checkMarketMakerShares,
  }),
  entry({
    key: 'company_website', specRows: [14], shape: 'scalar', group: 'other', sources: [...EXCHANGE_THEN_DOCS, 'CHITTORGARH'], exchangesAfterDocuments: true,
    storage: { ipos: ['company_website'] }, doorKeys: ['companyWebsite'], schema: z.string().max(255), check: check.checkWebsite,
  }),
  entry({
    key: 'competitive_strengths', specRows: [15], shape: 'list', group: 'other', sources: DOCUMENTS,
    storage: { ipo_details: ['competitive_strengths'] }, doorKeys: ['competitiveStrengths'],
    // D61: the verbatim heading plus first sentence, length-capped.
    schema: z.object({ text: z.string().trim().min(3).max(500) }), quotedKeys: ['text'], check: check.noCrossCheck,
  }),
  entry({
    key: 'anchor_investors', specRows: [21], shape: 'list', group: 'anchor', sources: ANY_SOURCE,
    storage: { anchor_investors: ['bid_date', 'total_shares_offered', 'total_amount_raised', 'anchor_investors_count', 'lock_in_50_percent_date', 'lock_in_remaining_date', 'investor_list'] },
    doorKeys: ['anchorInvestors'],
    schema: z.object({ name, type: z.string().min(2).max(60), shares: count, amount, percentOfIssue: amount }),
    quotedKeys: ['shares'], check: check.checkAnchor,
  }),
  entry({
    key: 'selling_shareholders', specRows: [22], shape: 'list', group: 'other', sources: DOCUMENTS,
    storage: { ipo_selling_shareholders: ['name', 'normalized_name', 'holder_type', 'shares_offered', 'amount_inr'] }, doorKeys: ['sellingShareholders'],
    schema: z.object({ name, holderType: opt(z.string().max(40)), sharesOffered: opt(count), amountInr: opt(amount) }),
    quotedKeys: ['sharesOffered'], check: check.checkSellingShareholders,
  }),
  entry({
    key: 'employee_discount', specRows: [23], shape: 'scalar', group: 'other', sources: EXCHANGE_THEN_DOCS,
    storage: { ipo_details: ['employee_discount'] }, doorKeys: ['employeeDiscount'], schema: amount, check: check.checkEmployeeDiscount,
  }),
  entry({
    // D88: one figure for all of an IPO's lead managers together, printed by the price band advert only.
    key: 'lead_managers_combined_record', specRows: [], shape: 'scalar', group: 'other', sources: ['ADVERT'],
    storage: { ipo_details: ['lead_managers_combined_record'] }, doorKeys: ['leadManagersCombinedRecord'],
    schema: z.object({ issues: count, closedBelow: opt(count) }),
    check: check.checkCombinedRecord,
  }),
  entry({
    key: 'company_address', specRows: [25], shape: 'scalar', group: 'other', sources: [...DOCUMENTS, 'CHITTORGARH'],
    storage: { ipo_details: ['company_address'] }, doorKeys: ['companyAddress'], schema: z.string().trim().min(10).max(1000), check: check.noCrossCheck,
  }),
  entry({
    key: 'company_phone', specRows: [25], shape: 'scalar', group: 'other', sources: [...DOCUMENTS, 'CHITTORGARH'],
    storage: { ipo_details: ['company_phone'] }, doorKeys: ['companyPhone'], schema: z.string().regex(/^[+()\d][\d\s()+\-/,.]{6,49}$/), check: check.noCrossCheck,
  }),
  entry({
    key: 'company_email', specRows: [25], shape: 'scalar', group: 'other', sources: [...DOCUMENTS, 'CHITTORGARH'],
    storage: { ipo_details: ['company_email'] }, doorKeys: ['companyEmail'], schema: z.string().email().max(255), check: check.noCrossCheck,
  }),
  entry({
    key: 'price_block', specRows: [26], shape: 'scalar', group: 'other', sources: EXCHANGES,
    storage: { listing_performance: ['previous_close_price', 'day_low_price', 'day_high_price', 'day_volume', 'since_listing_low_price', 'since_listing_high_price', 'share_action_ex_date', 'share_action_note'] },
    doorKeys: ['priceBlock'],
    schema: z.object({ previousClosePrice: opt(amount), dayLowPrice: opt(amount), dayHighPrice: opt(amount), dayVolume: opt(count), sinceListingLowPrice: opt(amount), sinceListingHighPrice: opt(amount) }),
    check: check.checkPriceBlock,
  }),
];

const BY_KEY = new Map(NEW_FIELDS.map((f) => [f.key, f]));
const BY_DOOR_KEY = new Map(NEW_FIELDS.flatMap((f) => f.doorKeys.map((k) => [k, f] as const)));

export const newField = (key: string): NewFieldSpec | null => BY_KEY.get(key) ?? null;
export const newFieldForDoorKey = (key: string): NewFieldSpec | null => BY_DOOR_KEY.get(key) ?? null;
