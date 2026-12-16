/**
 * OD-184 (pure): which stored price band ends of a CLOSED or LISTED IPO may be filled or corrected
 * from the band Chittorgarh's own detail page states for the row's page id.
 *
 * Report 82 prints ONE price once an issue has closed (the final issue price, T-308), so the band
 * itself is read from the detail page: "Price Band Rs 227 to Rs 239" for a book-built issue, or only
 * "Issue Price Rs 203 per share" for a fixed-price one. Who owns the stored value decides, exactly
 * as for OD-181 and OD-183: a blank is filled, Chittorgarh's own figure is replaced, everything else
 * is kept.
 */
import { credibleWitness, credibleWitnessValues } from './timetable-dates-report82-catch-up.js';

export const PRICE_BAND_CATCH_UP_TOOL = 'repair-price-band-from-chittorgarh-detail';
/** ICDR Reg 30(2): the cap is at most 120% of the floor. */
export const MAX_CAP_TO_FLOOR = 1.2;
/** A correction moves a price by a few percent. Past this ratio it is another issue, a split or a misprint. */
export const MAX_PRICE_RATIO = 2;
export const MAX_PRICE_RUPEES = 100_000;

export type PriceField = 'priceRangeMin' | 'priceRangeMax';
export type PageBand = { kind: 'BAND'; min: number; max: number } | { kind: 'SINGLE'; price: number };

export type PriceVerdict =
  | 'WRITE'
  | 'FILL'
  | 'NOOP_SAME'
  | 'NO_PAGE_ID'
  | 'DUPLICATE_PAGE_ID'
  | 'NOT_A_CANDIDATE'
  | 'FETCH_FAILED'
  | 'NO_BAND_ON_PAGE'
  | 'SINGLE_PRICE_BOOK_BUILT'
  | 'ALREADY_CAUGHT_UP'
  | 'KEEP_HELD'
  | 'REVIEW_IMPLAUSIBLE'
  | 'KEEP_UNTRACKED'
  | 'KEEP_ADMIN'
  | 'KEEP_DOCUMENT'
  | 'KEEP_EXCHANGE'
  | 'KEEP_CREDIBLE_WITNESS'
  | 'KEEP_OTHER_SOURCE'
  /** OD-218: an exchange-owned end the page disputes; the owning exchange must be asked before anything is decided. */
  | 'EXCHANGE_RECHECK'
  | 'REVIEW_EXCHANGE_CONFIRMS_STORED'
  | 'REVIEW_THREE_FIGURES';

const rupees = (raw: string): number | null => {
  const n = Number(raw.replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 && n <= MAX_PRICE_RUPEES ? n : null;
};
const RUPEE = '(?:₹|&#8377;|&#x20b9;|Rs\\.?)';
/** Markup between the parts of one value: tags, comments and spaces only, never free text or another number. */
const TAGS = '(?:\\s|&nbsp;|<[^>]*>)*';
const NUM = '([\\d,]+(?:\\.\\d+)?)';
const BAND_LABEL = />\s*Price\s*Band\s*<\/a>/i;
const BAND_ROW = new RegExp(`>\\s*Price\\s*Band\\s*</a>${TAGS}${RUPEE}${TAGS}${NUM}${TAGS}to${TAGS}${RUPEE}${TAGS}${NUM}${TAGS}(?:per\\s*share${TAGS})?<`, 'i');
const ISSUE_PRICE_ROW = new RegExp(`>\\s*Issue\\s*Price\\s*</a>${TAGS}${RUPEE}${TAGS}${NUM}${TAGS}per\\s*share${TAGS}<`, 'i');

/**
 * The band a Chittorgarh detail page states. A page with a "Price Band" row gives the band; a page
 * with NO such row and an "Issue Price" row gives one price (a fixed-price issue prints no band).
 * Null when the page prints neither, prints a band row that cannot be read, or prints a number that
 * is not a price.
 */
export function extractPriceBandFromDetailHtml(html: string): PageBand | null {
  if (!html) return null;
  if (BAND_LABEL.test(html)) {
    const band = BAND_ROW.exec(html);
    const min = band ? rupees(band[1]) : null;
    const max = band ? rupees(band[2]) : null;
    return min !== null && max !== null ? { kind: 'BAND', min, max } : null;
  }
  const single = ISSUE_PRICE_ROW.exec(html);
  const price = single ? rupees(single[1]) : null;
  return price !== null ? { kind: 'SINGLE', price } : null;
}

/** OD-218: what the owning exchange states NOW for one band end. `unavailable` = no key, failed, empty, ambiguous or capped read. */
export type ExchangeAnswer =
  | { status: 'read'; exchange: 'NSE' | 'BSE'; value: number | null }
  /** `noKey`: no request was made (no key, several keys, a non-EQ/SME key, no BSE number); not a failed read (OD-225). */
  | { status: 'unavailable'; cause: string; noKey?: true };

export interface PriceFieldInput {
  /** Absent until the pass has asked the owning exchange; see `decideField`. */
  exchange?: ExchangeAnswer;
  stored: number | null;
  source: string | null;
  lineage: unknown;
  held: boolean;
  witnesses?: unknown;
}
export interface PriceBandInput {
  hasPageId: boolean;
  duplicatePageId?: boolean;
  /** The stored `ipo_details.issue_type`, or null when none is stored. */
  issueType: string | null;
  /** The one price report 82 prints for the page id (null when the list has no row or no price). */
  listPrice: number | null;
  faceValue: number | null;
  min: PriceFieldInput;
  max: PriceFieldInput;
  /** undefined = page not read yet; 'FETCH_FAILED' = the read failed; null = the page states no price. */
  page?: PageBand | null | 'FETCH_FAILED';
  /** The daily job corrects again each run inside its window; the one-time tool freezes after one correction. */
  recorrect?: boolean;
}
export interface PriceDecision {
  field: PriceField;
  verdict: PriceVerdict;
  reason: string;
  reference: number | null;
  /** OD-197: this write restores a book-built band that was stored as one price; the lineage records it. */
  restoresCollapsedBand?: true;
  /** OD-225: the stored cap was below the final issue price both the list and the page state; no exchange could be asked. */
  impossiblePair?: true;
  /** OD-218: the written value is the owning exchange's own statement; it is stored with this source, not CHITTORGARH. */
  writeSource?: 'NSE' | 'BSE';
  /** E-band-xchg-3: the credible witness a KEEP_CREDIBLE_WITNESS was kept for, so the review line can name it. */
  witness?: { source: string; value: unknown };
}

/**
 * Whether the detail page is worth reading for this row: an end is blank, a book-built band is stored
 * with floor equal to cap, or the list's final price is not the stored cap. Everything else is left
 * alone without a page read, so a run reads a few dozen pages, never every closed IPO.
 */
export function isPriceBandCandidate(input: Pick<PriceBandInput, 'issueType' | 'listPrice' | 'min' | 'max'>): boolean {
  if (input.min.stored === null || input.max.stored === null) return true;
  if (input.issueType !== 'FIXED_PRICE' && input.min.stored === input.max.stored) return true;
  // The list prints the FINAL price, which for a book-built issue may sit anywhere inside the band. Only a price
  // outside the stored band says the stored band is wrong; one inside it is consistent and needs no page read.
  return input.listPrice !== null && (input.listPrice < input.min.stored || input.listPrice > input.max.stored);
}

/** Why a row is read, most urgent first; the pass reads in this order so a read cap never starves the blanks. */
export function priceBandNeedRank(input: Pick<PriceBandInput, 'issueType' | 'listPrice' | 'min' | 'max'>): number {
  if (input.min.stored === null || input.max.stored === null) return 0;
  if (input.issueType !== 'FIXED_PRICE' && input.min.stored === input.max.stored) return 1;
  return 2;
}

const toolOf = (lineage: unknown) =>
  lineage && typeof lineage === 'object' && typeof (lineage as Record<string, unknown>).tool === 'string' ? (lineage as Record<string, string>).tool : '';

/**
 * OD-197 (owner, 2026-12-14): a book-built issue stored with floor equal to cap holds one price where a
 * band belongs (a final prospectus prints one offer price, A35). When the page states a real band
 * (floor below cap) that contains the stored price, the page band may restore the row whoever wrote the
 * stored price. That exact case only: never a fixed-price issue, never a row whose two ends differ.
 */
export function isCollapsedBookBuiltBand(input: Pick<PriceBandInput, 'issueType' | 'min' | 'max'>, page: PageBand | null | undefined | 'FETCH_FAILED'): boolean {
  if (!page || page === 'FETCH_FAILED' || page.kind !== 'BAND' || !(page.min < page.max)) return false;
  if (input.issueType === 'FIXED_PRICE') return false;
  const stored = input.min.stored;
  if (stored === null || input.max.stored !== stored) return false;
  return stored >= page.min && stored <= page.max;
}

/** One end of a collapsed book-built band (OD-197): the owner of the stored price no longer decides. */
function decideCollapsedField(field: PriceField, f: PriceFieldInput, ref: number): PriceDecision {
  const say = (verdict: PriceVerdict, reason: string): PriceDecision => ({ field, verdict, reason, reference: ref });
  if (f.stored === ref) return say('NOOP_SAME', 'same price');
  if (f.held) return say('KEEP_HELD', 'locked IPO or admin-held field');
  if (f.source === 'ADMIN') return say('KEEP_ADMIN', 'an admin value is never replaced');
  // A credible source that stated this end as something other than the collapsed price and other than
  // the page's figure knows a third band; that is a disagreement for a person, not a restore.
  const third = credibleWitnessValues(f.witnesses).find((w) => Number(w.value) !== ref && Number(w.value) !== f.stored);
  if (third) return { ...say('KEEP_CREDIBLE_WITNESS', `${third.source} has stated ${String(third.value)} for this field; left for review`), witness: { source: third.source, value: third.value } };
  return {
    ...say('WRITE', `book-built band stored as one price (${String(f.stored)}); restored from the band the page states (OD-197)`),
    restoresCollapsedBand: true,
  };
}

/**
 * OD-218 (spec change to OD-184, extends OD-73 sameSourceRefresh to the closed rows' band): the page disputes an end
 * an exchange owns. Only that exchange's own current statement may change it; Chittorgarh only triggers the question.
 * A credible witness of another figure (a document, the other exchange) is checked first: nothing is written over it.
 */
function decideExchangeOwned(field: PriceField, f: PriceFieldInput, ref: number, owner: 'NSE' | 'BSE', listPrice: number | null = null): PriceDecision {
  const say = (verdict: PriceVerdict, reason: string): PriceDecision => ({ field, verdict, reason, reference: ref });
  // The owning exchange's own earlier statement of the stored figure is the very answer being re-asked, so it never
  // blocks the question (the walk records every ranked answer as a witness); any other credible source of a third figure does.
  const other = credibleWitnessValues(f.witnesses).find((w) => Number(w.value) !== ref && !(w.source === owner && Number(w.value) === f.stored));
  if (other) return { ...say('KEEP_CREDIBLE_WITNESS', `${other.source} has stated ${String(other.value)} for this field; left for review`), witness: { source: other.source, value: other.value } };
  const x = f.exchange;
  if (!x) return say('EXCHANGE_RECHECK', `${owner} owns this end and the page states another figure; ${owner} is asked again`);
  if (x.status === 'unavailable') {
    // OD-225: a cap below the final issue price the list and the page both print is impossible, whoever wrote it. Only when no
    // request was made at all (noKey) can the exchange not be asked; a failed or capped read stays unknown (OD-145, OD-218).
    if (x.noKey && field === 'priceRangeMax' && f.stored !== null && f.stored < ref && listPrice === ref) {
      return { ...say('WRITE', `stored cap ${f.stored} is below the final issue price ${ref} that the list and the page state; ${owner} cannot be asked (${x.cause}) (OD-225)`), impossiblePair: true };
    }
    return say('KEEP_EXCHANGE', `${owner} stated this price; its current statement could not be read (${x.cause})`);
  }
  if (x.exchange !== owner || x.value === null) return say('KEEP_EXCHANGE', `${owner} stated this price; it states nothing now for this end`);
  if (x.value === ref) {
    return { ...say('WRITE', `${owner} now states ${ref}, the figure the page states; the exchange corrects its own earlier figure (OD-218)`), writeSource: owner };
  }
  if (x.value === f.stored) return say('REVIEW_EXCHANGE_CONFIRMS_STORED', `${owner} still states ${String(f.stored)}; the page states ${ref}; nothing written`);
  return say('REVIEW_THREE_FIGURES', `stored ${String(f.stored)}, ${owner} now ${x.value}, page ${ref}; nothing written`);
}

function decideField(field: PriceField, f: PriceFieldInput, ref: number, recorrect = false, listPrice: number | null = null): PriceDecision {
  const say = (verdict: PriceVerdict, reason: string): PriceDecision => ({ field, verdict, reason, reference: ref });
  if (f.stored === ref) return say('NOOP_SAME', 'same price');
  if (f.held) return say('KEEP_HELD', 'locked IPO or admin-held field');
  if (f.stored === null) {
    // A blank is filled only when nobody more credible has a say on it.
    if (f.source === 'ADMIN') return say('KEEP_ADMIN', 'an admin owns this blank; it is never filled');
    const stated = credibleWitnessValues(f.witnesses);
    const differing = stated.find((w) => Number(w.value) !== ref);
    if (differing) return { ...say('KEEP_CREDIBLE_WITNESS', `${differing.source} has stated ${String(differing.value)} for this field; a website does not fill over it`), witness: { source: differing.source, value: differing.value } };
    return say('FILL', 'nothing stored; Chittorgarh is a ranked source for the band and fills the blank');
  }
  const exchangeOwned = f.source === 'NSE' || f.source === 'BSE';
  if (!exchangeOwned && !recorrect && toolOf(f.lineage) === PRICE_BAND_CATCH_UP_TOOL) return say('ALREADY_CAUGHT_UP', 'caught up once already; frozen from then on');
  const ratio = Math.max(f.stored, ref) / Math.min(f.stored, ref);
  if (ratio > MAX_PRICE_RATIO) return say('REVIEW_IMPLAUSIBLE', `page price is ${ratio.toFixed(1)} times the stored price; left for review`);
  if (f.source === null) return say('KEEP_UNTRACKED', 'stored price has no provenance row; left for review');
  if (f.source === 'ADMIN') return say('KEEP_ADMIN', 'an admin value is never replaced');
  if (f.source === 'DRHP') return say('KEEP_DOCUMENT', "the IPO's own document stated this price");
  if (f.source === 'NSE' || f.source === 'BSE') return decideExchangeOwned(field, f, ref, f.source, listPrice);
  const witness = credibleWitness(f.witnesses);
  if (witness) return say('KEEP_CREDIBLE_WITNESS', `${witness} has stated a price for this field; a website does not overrule it`);
  if (f.source === 'CHITTORGARH') return say('WRITE', "Chittorgarh's earlier figure, replaced by the band its own page states");
  return say('KEEP_OTHER_SOURCE', `${f.source} set this price; a website never replaces another source's value`);
}

const isWrite = (d: PriceDecision) => d.verdict === 'WRITE' || d.verdict === 'FILL';

/** The OD-184 answer-state table for one IPO: one decision per band end, then the pair is checked as a band. */
export function decidePriceBandCatchUp(input: PriceBandInput): PriceDecision[] {
  const both = (verdict: PriceVerdict, reason: string): PriceDecision[] =>
    (['priceRangeMin', 'priceRangeMax'] as const).map((field) => ({ field, verdict, reason, reference: null }));
  if (!input.hasPageId) return both('NO_PAGE_ID', 'no Chittorgarh page id on the row; a name is never used as identity');
  if (input.duplicatePageId) return both('DUPLICATE_PAGE_ID', 'two stored rows carry this page id; neither is written');
  if (!isPriceBandCandidate(input)) return both('NOT_A_CANDIDATE', 'stored band agrees with the list; page not read');
  if (input.page === undefined || input.page === 'FETCH_FAILED') return both('FETCH_FAILED', 'the detail page could not be read; nothing is concluded from a failed read');
  if (input.page === null) return both('NO_BAND_ON_PAGE', 'the detail page states neither a price band nor an issue price');

  let refMin: number;
  let refMax: number;
  if (input.page.kind === 'BAND') {
    refMin = input.page.min;
    refMax = input.page.max;
  } else {
    // One price is a band only for a fixed-price issue (floor = cap). For a book-built issue it is
    // the final issue price, which may sit below the cap, so it is never written as a band (T-308).
    // Two signals must agree: the stored issue type says fixed-price AND the page prints no band row.
    if (input.issueType !== 'FIXED_PRICE') {
      return both('SINGLE_PRICE_BOOK_BUILT', 'the page states one price and the issue is not stored as fixed-price; one price is not a band');
    }
    refMin = input.page.price;
    refMax = input.page.price;
  }
  const bandProblem =
    !Number.isInteger(refMin) || !Number.isInteger(refMax) ? `page band ${refMin} to ${refMax} is not in whole rupees, which the column cannot hold`
    : refMin > refMax ? `page band ${refMin} to ${refMax} has the floor above the cap`
    : refMax > refMin * MAX_CAP_TO_FLOOR ? `page band ${refMin} to ${refMax} is wider than ${MAX_CAP_TO_FLOOR} times the floor`
    : input.page.kind === 'BAND' && input.issueType === 'FIXED_PRICE' && refMin !== refMax ? 'the page states a band but the issue is stored as fixed-price'
    : input.faceValue !== null && refMin < input.faceValue ? `page floor ${refMin} is below the face value ${input.faceValue}`
    : null;
  if (bandProblem) return both('REVIEW_IMPLAUSIBLE', `${bandProblem}; left for review`).map((d, i) => ({ ...d, reference: i === 0 ? refMin : refMax }));

  const out = isCollapsedBookBuiltBand(input, input.page)
    ? [decideCollapsedField('priceRangeMin', input.min, refMin), decideCollapsedField('priceRangeMax', input.max, refMax)]
    : [decideField('priceRangeMin', input.min, refMin, input.recorrect, input.listPrice), decideField('priceRangeMax', input.max, refMax, input.recorrect, input.listPrice)];
  if (!out.some(isWrite)) return out;
  // The band as it would stand after the writes must itself be a legal band: a kept end beside a
  // written end can otherwise leave floor above cap.
  const after = (d: PriceDecision, f: PriceFieldInput) => (isWrite(d) ? d.reference : f.stored);
  const min = after(out[0], input.min);
  const max = after(out[1], input.max);
  let problem: string | null = null;
  if (min === null || max === null) problem = 'one end of the band would stay blank';
  else if (min > max) problem = `floor ${min} would sit above cap ${max}`;
  else if (max > min * MAX_CAP_TO_FLOOR) problem = `band ${min} to ${max} would be wider than ${MAX_CAP_TO_FLOOR} times the floor`;
  // A written end beside a KEPT end that disagrees with the page would leave a band neither source states.
  const keptDisagrees = [[out[0], input.min, refMin], [out[1], input.max, refMax]].some(
    ([d, f, ref]) => !isWrite(d as PriceDecision) && (d as PriceDecision).verdict !== 'NOOP_SAME' && (f as PriceFieldInput).stored !== ref
  );
  if (!problem && keptDisagrees) problem = 'the page disagrees with an end that is kept';
  if (!problem) return out;
  return out.map((d) => (isWrite(d) ? { ...d, verdict: 'REVIEW_IMPLAUSIBLE' as const, reason: `${problem}; left for review` } : d));
}

/** page id -> the one price report 82 prints; two list rows for one page that disagree give null. */
export function collectListPriceByPageId(
  records: ReadonlyArray<Record<string, unknown>>, pageIdOf: (href: string | undefined) => string | null
): Map<string, number | null> {
  const out = new Map<string, number | null>();
  for (const r of records) {
    const href = /href\s*=\s*['"]([^'"]+)['"]/i.exec(String(r.Company ?? ''))?.[1];
    const id = pageIdOf(href);
    if (!id) continue;
    const parts = String(r['Issue Price (Rs.)'] ?? '').split(/\s+to\s+/i).map((p) => rupees(p.trim())).filter((n): n is number => n !== null);
    const price = parts.length > 0 ? parts[parts.length - 1] : null;
    if (!out.has(id)) out.set(id, price);
    else if (out.get(id) !== price) out.set(id, null);
  }
  return out;
}
