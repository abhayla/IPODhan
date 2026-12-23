/**
 * OD-183 (pure): which stored open and close dates of a CLOSED or LISTED IPO may be corrected from
 * the dates Chittorgarh's IPO list (report 82) states for the row's own page id.
 *
 * The bidding window of an issue that has closed is history: it can no longer move, the exchanges
 * stop serving it, and the stored date is whatever a website wrote at the time. Who owns the stored
 * value decides: Chittorgarh's own date is replaced by its final one; a date from a RETIRED website
 * is replaced only when the caller says the owner allowed it; a document and an admin value are
 * always kept. OD-198 (owner, 2026-12-14) adds two cases that only the one-time tool switches on: a
 * date with no provenance row, and a date an exchange stated before the issue's close moved later.
 */
import { chittorgarhPageId } from '@ipodhan/shared/repositories';
import { report82ListingDate } from '../utils/report82-listing-date.js';

export const DATES_CATCH_UP_TOOL = 'repair-open-close-dates-from-report82';
/** Websites the scraper no longer reads; none of them is BSE, NSE or the IPO's own document. */
export const RETIRED_WEBSITE_SOURCES: readonly string[] = ['MONEYCONTROL', 'API_FALLBACK', 'INVESTORGAIN_GMP'];
/** A correction moves a date by days. Further apart than this is another issue or a misprint. */
export const MAX_DATE_SHIFT_DAYS = 30;
/** The longest bidding window an Indian public issue keeps open, with room for an extension. */
export const MAX_WINDOW_DAYS = 21;

export type DateField = 'openDate' | 'closeDate' | 'listingDate';
export interface ListWindow { openDate: string | null; closeDate: string | null; listingDate?: string | null }
/** Days after the close within which an Indian public issue lists, with room for a postponement. */
export const MAX_CLOSE_TO_LISTING_DAYS = 30;
export type ReferenceWindow = ListWindow | 'AMBIGUOUS';

export type DateVerdict =
  | 'WRITE'
  | 'KEEP_LISTED'
  | 'NOOP_SAME'
  | 'NO_PAGE_ID'
  | 'DUPLICATE_PAGE_ID'
  | 'REFERENCE_AMBIGUOUS'
  | 'NO_REFERENCE'
  | 'KEEP_EMPTY'
  | 'ALREADY_CAUGHT_UP'
  | 'KEEP_HELD'
  | 'REVIEW_IMPLAUSIBLE'
  | 'KEEP_UNTRACKED'
  | 'KEEP_ADMIN'
  | 'KEEP_DOCUMENT'
  | 'KEEP_EXCHANGE'
  | 'KEEP_CREDIBLE_WITNESS'
  | 'KEEP_RETIRED_WEBSITE'
  | 'KEEP_OTHER_SOURCE';

export interface DateFieldInput {
  stored: string | null;
  source: string | null;
  lineage: unknown;
  held: boolean;
  /** `field_sources.witnesses`: what each source answered when the field was last asked about. */
  witnesses?: unknown;
  /** IST calendar day the provenance row was last written (yyyy-mm-dd); null when unknown. */
  sourceWrittenDay?: string | null;
  /** `field_protection_metadata.manually_edited_at` is set for the field, protected or not. */
  manuallyEdited?: boolean;
}
export interface DatesInput {
  hasPageId: boolean;
  duplicatePageId?: boolean;
  reference: ReferenceWindow | undefined;
  open: DateFieldInput;
  close: DateFieldInput;
  listingDate: string | null;
  /** Today in IST, yyyy-mm-dd. */
  today: string;
  /** True only when the owner allowed a retired website's date to be replaced. */
  replaceRetiredWebsite: boolean;
  /** The daily job follows the list each run; the one-time tool freezes a date after one correction. */
  recorrect?: boolean;
  /**
   * OD-198 (owner, 2026-12-14): the list may also replace a date with no provenance row, and a date
   * an exchange stated on or before the stored close day of an issue whose close then moved later.
   */
  replaceStaleOrUnsourced?: boolean;
  /**
   * OD-203: the daily job fills a BLANK open or close date from the list (a row created or left without them).
   * Off for the one-time tool, which keeps OD-183's 'nothing stored: nothing written'.
   */
  fillBlankFromList?: boolean;
}
export interface DateDecision { field: DateField; verdict: DateVerdict; reason: string; reference: string | null; rule?: typeof STALE_DATE_RULE | typeof BLANK_FILL_RULE }
export const STALE_DATE_RULE = 'OD-198';
export const BLANK_FILL_RULE = 'OD-203';

const ISO = /^(\d{4}-\d{2}-\d{2})(?:[T ]|$)/;
/** The date part of an ISO text, read literally (never through `new Date`, which shifts a day in IST). */
export function isoDay(raw: unknown): string | null {
  const m = typeof raw === 'string' ? ISO.exec(raw.trim()) : null;
  return m ? m[1] : null;
}
const dayNumber = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
export const daysBetween = (a: string, b: string) => dayNumber(b) - dayNumber(a);

/** page id -> the window the list states; two list rows for one page that disagree are AMBIGUOUS. */
export function collectWindowsByPageId(records: ReadonlyArray<Record<string, unknown>>): Map<string, ReferenceWindow> {
  const out = new Map<string, ReferenceWindow>();
  for (const r of records) {
    const href = /href\s*=\s*['"]([^'"]+)['"]/i.exec(String(r.Company ?? ''))?.[1];
    const id = chittorgarhPageId(href);
    if (!id) continue;
    const w: ListWindow = { openDate: isoDay(r['~Issue_Open_Date']), closeDate: isoDay(r['~IssueCloseDate']), listingDate: report82ListingDate(r) ?? null };
    const seen = out.get(id);
    if (seen === undefined) out.set(id, w);
    else if (seen !== 'AMBIGUOUS' && (seen.openDate !== w.openDate || seen.closeDate !== w.closeDate || (seen.listingDate ?? null) !== (w.listingDate ?? null))) out.set(id, 'AMBIGUOUS');
  }
  return out;
}

const toolOf = (lineage: unknown) =>
  lineage && typeof lineage === 'object' && typeof (lineage as Record<string, unknown>).tool === 'string' ? (lineage as Record<string, string>).tool : '';

/**
 * Sources the owner calls credible for overriding a stored value (2026-12-13), plus the admin. A
 * witness keeps the raw manifest code, so the IPO's own document appears as `DOC` (never `DRHP`,
 * which is only the top-level provenance label).
 */
export const CREDIBLE_SOURCES: readonly string[] = ['NSE', 'BSE', 'DOC', 'DRHP', 'RHP', 'PROSPECTUS', 'PRICE_BAND_AD', 'CORRIGENDUM', 'ADMIN'];

/** Every value a credible source stated for this field, with the source that stated it. */
export function credibleWitnessValues(witnesses: unknown): Array<{ source: string; value: unknown }> {
  if (!Array.isArray(witnesses)) return [];
  const out: Array<{ source: string; value: unknown }> = [];
  for (const w of witnesses) {
    const source = w && typeof w === 'object' ? String((w as Record<string, unknown>).source ?? '') : '';
    const value = w && typeof w === 'object' ? (w as Record<string, unknown>).value : null;
    if (CREDIBLE_SOURCES.includes(source) && value !== null && value !== undefined && String(value).trim() !== '') out.push({ source, value });
  }
  return out;
}

/**
 * A credible source that stated a value for this field, whatever the provenance label says. The
 * consolidator does not re-stamp provenance when a second source repeats the stored value (OD-73), so
 * a value labelled CHITTORGARH can be one an exchange or a document has confirmed; such a value is
 * not Chittorgarh's alone.
 */
export function credibleWitness(witnesses: unknown): string | null {
  return credibleWitnessValues(witnesses)[0]?.source ?? null;
}

const EXCHANGES: readonly string[] = ['NSE', 'BSE'];

/**
 * OD-198: the credible witness that still stands against the list date, if any. A witness that states
 * the list date agrees with it; the stale exchange repeating its own stored date is the value being
 * replaced. Any other credible statement keeps the row for a person.
 */
export function witnessAgainstListDate(f: DateFieldInput, ref: string, staleOwner: string | null): string | null {
  for (const w of credibleWitnessValues(f.witnesses)) {
    const stated = isoDay(String(w.value));
    if (stated === ref) continue;
    if (staleOwner && w.source === staleOwner && stated === f.stored) continue;
    return w.source;
  }
  return null;
}

/**
 * The IST day production began letting NSE and BSE move their own open and close date (OD-73,
 * `sameSourceRefresh`, release of 2026-12-13). An exchange date of an issue that closed before it could
 * not follow an extension; one that closed on or after it was restated by the exchange to the end.
 * This is PRODUCTION's day. Staging has had OD-73 since 2026-09-23, so on staging an exchange WRITE in
 * the tool's dry run can be a confirmed date: read each one before an apply there.
 */
export const EXCHANGE_SELF_REFRESH_LIVE_DAY = '2026-12-13';

/**
 * OD-198: the issue was extended after the exchange stated this date. All of: the issue closed before
 * exchanges could refresh their own date; the stored close is itself an exchange's or unsourced (a
 * Chittorgarh close being corrected is not an extension); the list's close is later; and the field's
 * value was last changed on or before the stored close day.
 */
export function closeMovedLaterAfterStatement(close: DateFieldInput, refClose: string | null, f: DateFieldInput): boolean {
  if (!close.stored || !refClose || !f.sourceWrittenDay) return false;
  // A close that is itself kept (held, locked or admin-edited) is no evidence the issue moved.
  if (close.held || close.manuallyEdited) return false;
  if (close.stored >= EXCHANGE_SELF_REFRESH_LIVE_DAY) return false;
  if (close.source !== null && !EXCHANGES.includes(close.source)) return false;
  return refClose > close.stored && f.sourceWrittenDay <= close.stored;
}

interface StaleRule { allowed: boolean; extended: boolean }

function decideField(field: 'openDate' | 'closeDate', f: DateFieldInput, ref: string | null, replaceRetired: boolean, recorrect = false, stale: StaleRule = { allowed: false, extended: false }, fillBlank = false): DateDecision {
  const say = (verdict: DateVerdict, reason: string): DateDecision => ({ field, verdict, reason, reference: ref });
  const sayStale = (reason: string): DateDecision => ({ field, verdict: 'WRITE', reason, reference: ref, rule: STALE_DATE_RULE });
  if (!ref) return say('NO_REFERENCE', 'the list states no date for this page id');
  if (!f.stored) {
    if (!fillBlank) return say('KEEP_EMPTY', 'nothing stored; filling a blank is not a correction');
    // OD-203: a blank is Chittorgarh's to fill unless an admin cleared it, it is held, or a credible source has spoken.
    if (f.source === 'ADMIN') return say('KEEP_ADMIN', 'an admin cleared this date; it stays blank');
    if (f.held || f.manuallyEdited) return say('KEEP_HELD', 'locked IPO or admin-held field; it stays blank');
    const spoke = credibleWitness(f.witnesses);
    if (spoke) return say('KEEP_CREDIBLE_WITNESS', `${spoke} has stated a date for this field; a website does not fill over it`);
    return { field, verdict: 'WRITE', reason: `no date stored; filled from the list (${BLANK_FILL_RULE})`, reference: ref, rule: BLANK_FILL_RULE };
  }
  if (f.stored === ref) return say('NOOP_SAME', 'same date');
  if (!recorrect && toolOf(f.lineage) === DATES_CATCH_UP_TOOL) return say('ALREADY_CAUGHT_UP', 'caught up once already; frozen from then on');
  if (f.held) return say('KEEP_HELD', 'locked IPO or admin-held field');
  if (Math.abs(daysBetween(f.stored, ref)) > MAX_DATE_SHIFT_DAYS) {
    return say('REVIEW_IMPLAUSIBLE', `list date is ${daysBetween(f.stored, ref)} days from the stored date; left for review`);
  }
  if (stale.allowed && f.manuallyEdited && (f.source === null || EXCHANGES.includes(f.source))) {
    return say('KEEP_ADMIN', 'an admin edit is recorded for this field; never replaced');
  }
  if (f.source === null) {
    if (!stale.allowed) return say('KEEP_UNTRACKED', 'stored date has no provenance row; left for review');
    const against = witnessAgainstListDate(f, ref, null);
    if (against) return say('KEEP_CREDIBLE_WITNESS', `${against} has stated another date for this field; left for review`);
    return sayStale(`stored date has no recorded writer; replaced by the list date (${STALE_DATE_RULE})`);
  }
  if (f.source === 'ADMIN') return say('KEEP_ADMIN', 'an admin value is never replaced');
  if (f.source === 'DRHP') return say('KEEP_DOCUMENT', "the IPO's own document stated this date");
  if (EXCHANGES.includes(f.source)) {
    // An extension moves dates later, never earlier; an earlier list date is not this case.
    if (!stale.allowed || !stale.extended || ref < f.stored) return say('KEEP_EXCHANGE', `${f.source} stated this date`);
    const against = witnessAgainstListDate(f, ref, f.source);
    if (against) return say('KEEP_CREDIBLE_WITNESS', `${against} has stated another date for this field; left for review`);
    return sayStale(`${f.source} stated this date on ${f.sourceWrittenDay}, before the issue's close moved later; replaced by the list date (${STALE_DATE_RULE})`);
  }
  const witness = credibleWitness(f.witnesses);
  if (witness) return say('KEEP_CREDIBLE_WITNESS', `${witness} has stated a date for this field; a website does not overrule it`);
  if (f.source === 'CHITTORGARH') return say('WRITE', "Chittorgarh's earlier date, replaced by its own final date");
  if (RETIRED_WEBSITE_SOURCES.includes(f.source)) {
    return replaceRetired
      ? say('WRITE', `date from the retired website ${f.source}, replaced by the list date`)
      : say('KEEP_RETIRED_WEBSITE', `date from the retired website ${f.source}; kept until the owner allows its replacement`);
  }
  return say('KEEP_OTHER_SOURCE', `${f.source} set this date; a website never replaces another source's value`);
}

/** The OD-183 answer-state table for one IPO: one decision per date field, then the pair is checked as a window. */
export function decideDatesCatchUp(input: DatesInput): DateDecision[] {
  const both = (verdict: DateVerdict, reason: string): DateDecision[] =>
    (['openDate', 'closeDate'] as const).map((field) => ({ field, verdict, reason, reference: null }));
  if (!input.hasPageId) return both('NO_PAGE_ID', 'no Chittorgarh page id on the row; a name is never used as identity');
  if (input.duplicatePageId) return both('DUPLICATE_PAGE_ID', 'two stored rows carry this page id; neither is written');
  if (input.reference === 'AMBIGUOUS') return both('REFERENCE_AMBIGUOUS', 'the list holds two rows for this page id with different dates');
  if (input.reference === undefined) return both('NO_REFERENCE', 'the list has no row for this page id');
  const ref = input.reference;
  const stale = (f: DateFieldInput): StaleRule => ({
    allowed: !!input.replaceStaleOrUnsourced,
    extended: closeMovedLaterAfterStatement(input.close, ref.closeDate, f),
  });
  const out = [
    decideField('openDate', input.open, ref.openDate, input.replaceRetiredWebsite, input.recorrect, stale(input.open), input.fillBlankFromList),
    decideField('closeDate', input.close, ref.closeDate, input.replaceRetiredWebsite, input.recorrect, stale(input.close), input.fillBlankFromList),
  ];
  if (!out.some((d) => d.verdict === 'WRITE')) return out;

  // The window as it would stand after the writes must be a real, finished bidding window.
  const after = (d: DateDecision, f: DateFieldInput) => (d.verdict === 'WRITE' ? d.reference : f.stored);
  const open = after(out[0], input.open);
  const close = after(out[1], input.close);
  let problem: string | null = null;
  if (open && close && daysBetween(open, close) < 0) problem = `open ${open} would fall after close ${close}`;
  else if (open && close && daysBetween(open, close) > MAX_WINDOW_DAYS) problem = `window ${open} to ${close} would be longer than ${MAX_WINDOW_DAYS} days`;
  else if (close && daysBetween(close, input.today) <= 0) problem = `close ${close} would be today or later for an issue stored as closed`;
  else if (open && daysBetween(open, input.today) <= 0) problem = `open ${open} would be today or later for an issue stored as closed`;
  else if (close && input.listingDate && daysBetween(close, input.listingDate) <= 0) problem = `close ${close} would not be before the listing date ${input.listingDate}`;
  if (!problem) return out;
  return out.map((d) => (d.verdict === 'WRITE' ? { ...d, verdict: 'REVIEW_IMPLAUSIBLE' as const, reason: `${problem}; left for review` } : d));
}

export interface ListingDateInput {
  hasPageId: boolean;
  duplicatePageId?: boolean;
  reference: ReferenceWindow | undefined;
  listing: DateFieldInput;
  /** The close date as it will stand after this run's own open/close writes. */
  closeDate: string | null;
  replaceRetiredWebsite: boolean;
  /** The row's status. A LISTED row has its evidence (OD-190); its date is only ever filled when blank. */
  status?: string;
  /** IST calendar day; a listing date after it cannot be filled onto a LISTED row. */
  today?: string;
}

/**
 * OD-188 answer-state table for `ipos.listing_date` of a CLOSED or LISTED IPO. The date a website
 * stores before the listing is the tentative one; the list later states the day the shares listed.
 * Chittorgarh may fill a blank and replace its OWN earlier date as often as its list moves; a date an
 * exchange, a document or an admin stated (as owner or as witness) is never replaced by it.
 */
export function decideListingDateCatchUp(input: ListingDateInput): DateDecision {
  const ref = input.reference && input.reference !== 'AMBIGUOUS' ? input.reference.listingDate ?? null : null;
  const say = (verdict: DateVerdict, reason: string): DateDecision => ({ field: 'listingDate', verdict, reason, reference: ref });
  if (!input.hasPageId) return say('NO_PAGE_ID', 'no Chittorgarh page id on the row; a name is never used as identity');
  if (input.duplicatePageId) return say('DUPLICATE_PAGE_ID', 'two stored rows carry this page id; neither is written');
  if (input.reference === 'AMBIGUOUS') return say('REFERENCE_AMBIGUOUS', 'the list holds two rows for this page id with different dates');
  if (!ref) return say('NO_REFERENCE', 'the list states no listing date for this page id');
  const f = input.listing;
  if (f.stored === ref) return say('NOOP_SAME', 'same date');
  if (f.held) return say('KEEP_HELD', 'locked IPO or admin-held field');
  // OD-190: a LISTED row already has its evidence. A website list never rewrites its date (any age, any source).
  if (input.status === 'LISTED' && f.stored) return say('KEEP_LISTED', 'LISTED rows keep their listing date; only a blank is filled');
  if (!input.closeDate) return say('REVIEW_IMPLAUSIBLE', 'no close date stored; a listing date cannot be checked against it');
  const afterClose = daysBetween(input.closeDate, ref);
  if (afterClose <= 0) return say('REVIEW_IMPLAUSIBLE', `list listing date ${ref} is not after the close ${input.closeDate}; left for review`);
  if (afterClose > MAX_CLOSE_TO_LISTING_DAYS) return say('REVIEW_IMPLAUSIBLE', `list listing date ${ref} is ${afterClose} days after the close; left for review`);
  // Exchanges do not trade on Saturday or Sunday: such a date is a typo or a placeholder, never a listing day.
  const weekday = new Date(`${ref}T00:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6) return say('REVIEW_IMPLAUSIBLE', `list listing date ${ref} falls on a weekend; left for review`);
  if (input.status === 'LISTED' && input.today && ref > input.today) return say('REVIEW_IMPLAUSIBLE', `list listing date ${ref} is in the future for a LISTED row; left for review`);
  if (!f.stored) {
    // A blank an admin cleared, or one a credible source has spoken on, is not Chittorgarh's to fill.
    if (f.source === 'ADMIN') return say('KEEP_ADMIN', 'an admin cleared this date; it stays blank');
    const spoke = credibleWitness(f.witnesses);
    if (spoke) return say('KEEP_CREDIBLE_WITNESS', `${spoke} has stated a date for this field; a website does not fill over it`);
    return say('WRITE', 'no listing date stored; filled from the list');
  }
  if (Math.abs(daysBetween(f.stored, ref)) > MAX_DATE_SHIFT_DAYS) {
    return say('REVIEW_IMPLAUSIBLE', `list date is ${daysBetween(f.stored, ref)} days from the stored date; left for review`);
  }
  if (f.source === null) return say('KEEP_UNTRACKED', 'stored date has no provenance row; left for review');
  if (f.source === 'ADMIN') return say('KEEP_ADMIN', 'an admin value is never replaced');
  if (f.source === 'DRHP') return say('KEEP_DOCUMENT', "the IPO's own document stated this date");
  if (f.source === 'NSE' || f.source === 'BSE') return say('KEEP_EXCHANGE', `${f.source} stated this date`);
  const witness = credibleWitness(f.witnesses);
  if (witness) return say('KEEP_CREDIBLE_WITNESS', `${witness} has stated a date for this field; a website does not overrule it`);
  if (f.source === 'CHITTORGARH') return say('WRITE', "Chittorgarh's earlier (tentative) listing date, replaced by the date its list states now");
  if (RETIRED_WEBSITE_SOURCES.includes(f.source)) {
    return input.replaceRetiredWebsite
      ? say('WRITE', `date from the retired website ${f.source}, replaced by the list date`)
      : say('KEEP_RETIRED_WEBSITE', `date from the retired website ${f.source}; kept until the owner allows its replacement`);
  }
  return say('KEEP_OTHER_SOURCE', `${f.source} set this date; a website never replaces another source's value`);
}
