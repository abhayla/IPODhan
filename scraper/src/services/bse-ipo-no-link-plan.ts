/**
 * E-bse-ipo-no-gap, pure decision (root-cause-first rule 3: the daily pass and the hand tool call this one function).
 *
 * Question: which stored IPO row does a BSE detail record (one IPO_NO) belong to? Answered only when it is
 * certain: exact normalized name, the same open and close date (an extended issue compares the open date only),
 * the same price max when both are known (when BSE states no price, the same market lot when both are known), exactly one candidate, no twin row, and a number no row holds.
 * "Exactly one" counts only when EVERY number in the range was read (`incomplete` unset) and the row shows no other number.
 * Anything less writes nothing and is named for review (the answer-state table in spec 2.3.3.2, OD-85 section).
 */
import { compactCompanyNameKey } from '@ipodhan/shared/utils/company-name-normalizer';

export const BSE_KEY_TOOL = 'link-bse-ipo-no';
/** Twin rows: another stored row with the same name and an open date this close counts as the same offering. */
export const TWIN_WINDOW_DAYS = 180;

export interface KeyRow {
  id: string;
  slug: string;
  companyName: string;
  status: string;
  openDate: string | null;
  closeDate: string | null;
  priceMax: number | null;
  lotSize?: number | null;
  /** offering_type = IPO and not hidden. A row out of scope is never judged but still counts as a twin. */
  inScope: boolean;
  /** Admin hold or scraper write block: never judged. */
  held: boolean;
  /** Holds a BSE_IPO_NO source key in ANY state (ACTIVE, SUPERSEDED, RELEASED, DISPUTED). */
  hasBseKey: boolean;
  /** The row's BSE key is DISPUTED or RELEASED: a person's call (OD-85), listed, never touched. */
  bseKeyNeedsPerson: boolean;
  /** `ipos.bse_ipo_no` as stored. */
  bseIpoNo?: number | null;
  /** The number of the row's ACTIVE BSE_IPO_NO key. */
  activeKeyNo?: number | null;
  /** Every BSE_IPO_NO key on the row, for the skip line. */
  keySummary?: string | null;
}

export interface BseDetail {
  ipoNo: number;
  name: string;
  open: string | null;
  close: string | null;
  /** The Issue_Period carried a pipe note (extended issue): the close date is not comparable. */
  extended: boolean;
  priceMax: number | null;
  lot?: number | null;
}

export type KeyVerdict =
  | 'LINK'
  | 'COLUMN_FILL'
  | 'TWIN'
  | 'AMBIGUOUS'
  | 'INCOMPLETE'
  | 'TAKEN'
  | 'HAS_KEY'
  | 'KEY_COLUMN_DIFFERS'
  | 'NUMBER_DIFFERS'
  | 'DATE_DIFFERS'
  | 'NO_MATCH'
  | 'NO_DATE';

export interface KeyDecision {
  row: KeyRow;
  verdict: KeyVerdict;
  detail?: BseDetail;
  reason: string;
}

export interface KeyPlanOptions {
  /** IST calendar day, YYYY-MM-DD. */
  today: string;
  /** Live pass: judge only rows not yet closed or closed within this many days. null = judge every keyless row (repair tool). */
  closedWithinDays: number | null;
  /** Set when some number in the range was not read: why. No row is then linked, a second record may be the unread one. */
  incomplete?: string | null;
  /** A keyless row that opened before this day is not judged: the read did not go that far down. */
  coveredSince?: string | null;
  /** Called for every row that gets no decision, with the reason. */
  onSkip?: (row: KeyRow, reason: string) => void;
}

const dayNumber = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
const nameKey = (name: string): string => compactCompanyNameKey(String(name ?? ''));

export function inJudgedWindow(row: KeyRow, opts: KeyPlanOptions): boolean {
  if (opts.closedWithinDays === null) return true;
  if (!row.closeDate) return true;
  return dayNumber(opts.today) - dayNumber(row.closeDate) <= opts.closedWithinDays;
}

function matches(row: KeyRow, d: BseDetail): { name: boolean; dates: boolean } {
  const name = nameKey(row.companyName) !== '' && nameKey(row.companyName) === nameKey(d.name);
  const openOk = !!row.openDate && row.openDate === d.open;
  const closeOk = d.extended ? true : !!row.closeDate && row.closeDate === d.close;
  const bandOk = row.priceMax == null || d.priceMax == null || row.priceMax === d.priceMax;
  // A fixed-price record carries no price to compare, so its market lot stands in for it.
  const lotOk = d.priceMax != null || row.lotSize == null || d.lot == null || row.lotSize === d.lot;
  return { name, dates: openOk && closeOk && bandOk && lotOk };
}

/**
 * `allRows` = every stored row (hidden and non-IPO too: they are twins). `bound` = every IPO_NO that any row holds
 * in any state. Rows are judged in `allRows` order; the output has one decision per judged in-scope keyless row,
 * plus HAS_KEY for rows whose key needs a person.
 */
export function planBseKeyLinks(allRows: readonly KeyRow[], details: readonly BseDetail[], bound: ReadonlySet<number>, opts: KeyPlanOptions): KeyDecision[] {
  const out: KeyDecision[] = [];
  const claimed = new Map<number, string>();
  for (const row of allRows) {
    if (!row.inScope) {
      opts.onSkip?.(row, 'not an IPO, or hidden');
      continue;
    }
    if (row.held) {
      opts.onSkip?.(row, 'locked from scraper writes');
      continue;
    }
    if (row.hasBseKey) {
      const key = row.activeKeyNo ?? null;
      if (row.bseKeyNeedsPerson) out.push({ row, verdict: 'HAS_KEY', reason: 'row holds a DISPUTED or RELEASED BSE key: a person decides (OD-85)' });
      else if (key != null && row.bseIpoNo == null) out.push({ row, verdict: 'COLUMN_FILL', reason: `ACTIVE BSE key ${key} but no number on the row` });
      else if (key != null && row.bseIpoNo !== undefined && row.bseIpoNo !== key)
        out.push({ row, verdict: 'KEY_COLUMN_DIFFERS', reason: `ACTIVE BSE key ${key} but the row shows ${row.bseIpoNo}: a person decides` });
      else opts.onSkip?.(row, `already holds a BSE key (${row.keySummary ?? 'state unknown'})`);
      continue;
    }
    if (!row.openDate) {
      out.push({ row, verdict: 'NO_DATE', reason: 'no open date stored: not judged' });
      continue;
    }
    if (!inJudgedWindow(row, opts)) {
      opts.onSkip?.(row, `closed more than ${opts.closedWithinDays} days ago: the repair tool judges it`);
      continue;
    }

    if (opts.coveredSince && row.openDate < opts.coveredSince) {
      opts.onSkip?.(row, `opened before ${opts.coveredSince}, further back than this read covers`);
      continue;
    }

    const key = nameKey(row.companyName);
    const twins = allRows.filter(
      (o) =>
        o.id !== row.id && nameKey(o.companyName) === key && key !== '' && (!o.openDate || Math.abs(dayNumber(o.openDate) - dayNumber(row.openDate as string)) <= TWIN_WINDOW_DAYS)
    );
    const nameHits = details.filter((d) => matches(row, d).name);
    if (nameHits.length === 0) {
      out.push({ row, verdict: 'NO_MATCH', reason: 'no BSE record read with this name' });
      continue;
    }
    if (twins.length > 0) {
      out.push({ row, verdict: 'TWIN', reason: `another stored row has the same name (${twins.map((t) => t.slug).join(', ')}): neither is keyed (OD-182)` });
      continue;
    }
    const full = nameHits.filter((d) => matches(row, d).dates);
    if (full.length === 0) {
      out.push({ row, verdict: 'DATE_DIFFERS', detail: nameHits[0], reason: `name matches BSE ${nameHits.map((d) => d.ipoNo).join(',')} but a date, the price band or the lot differs` });
      continue;
    }
    if (full.length > 1) {
      out.push({ row, verdict: 'AMBIGUOUS', reason: `${full.length} BSE records match: ${full.map((d) => d.ipoNo).join(', ')}` });
      continue;
    }
    const d = full[0];
    if (bound.has(d.ipoNo) || (claimed.has(d.ipoNo) && claimed.get(d.ipoNo) !== row.id)) {
      out.push({ row, verdict: 'TAKEN', detail: d, reason: `IPO_NO ${d.ipoNo} is already bound to a row` });
      continue;
    }
    if (row.bseIpoNo != null && row.bseIpoNo !== d.ipoNo) {
      out.push({ row, verdict: 'NUMBER_DIFFERS', detail: d, reason: `row shows BSE ${row.bseIpoNo}, the matching record read is ${d.ipoNo}: a person decides` });
      continue;
    }
    if (opts.incomplete) {
      out.push({ row, verdict: 'INCOMPLETE', detail: d, reason: `BSE ${d.ipoNo} matches, but ${opts.incomplete}: a second matching record cannot be ruled out` });
      continue;
    }
    claimed.set(d.ipoNo, row.id);
    out.push({ row, verdict: 'LINK', detail: d, reason: `exact name and dates, BSE ${d.ipoNo}` });
  }
  return out;
}

/** Which IPO_NOs the live pass reads: unbound numbers in [lowest bound of recent rows - 10, highest bound + 30], newest first, capped. */
export function numbersToRead(boundRecent: readonly number[], boundAll: ReadonlySet<number>, cap: number): number[] {
  if (boundRecent.length === 0 || cap <= 0) return [];
  const lo = Math.min(...boundRecent) - 10;
  const hi = Math.max(...boundAll, ...boundRecent) + 30;
  const out: number[] = [];
  for (let n = hi; n >= lo && out.length < cap; n--) if (!boundAll.has(n)) out.push(n);
  return out;
}

/**
 * The hand tool's starting range (lowest recent bound - 10 to highest bound + 30). It is only the minimum: the pass
 * reads on below and above it (`readBseRange`). --from/--to only widen it, in either order. Null when there is no anchor.
 */
export function repairNumberRange(boundAll: Iterable<number>, boundRecent: readonly number[], from: number | null, to: number | null): { hi: number; lo: number } | null {
  if (boundRecent.length === 0) return null;
  const hi = Math.max(...boundAll, ...boundRecent) + 30;
  const lo = Math.min(...boundRecent) - 10;
  const asked = [from, to].filter((n): n is number => n !== null);
  return { hi: Math.max(hi, ...asked), lo: Math.max(1, Math.min(lo, ...asked)) };
}
