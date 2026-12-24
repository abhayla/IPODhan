/**
 * OD-237 guard for the report-82 fresh/OFS fill (and its OD-180 refresh): a Chittorgarh split is only as true
 * as the issue size it is checked against. The report's own reconcile check compares the split with the same
 * report's issue amount, so it proves the report agrees with itself and nothing more (Kanohar, 16 Dec 2026:
 * split 3,000,000,000 + 7,557,400,000 = Chittorgarh's own issue size, while NSE read 7,027,688,926 and a
 * CRITICAL conflict stayed open). Pure: the job and the blanking repair call the same function.
 *
 * Answer states: stored issue size owned by an exchange, a document (scraper_source DRHP covers every offer document) or an admin AND inside the band of fresh + OFS
 * (SPLIT_TO_SIZE_MIN..MAX of the issue size) AND no open CRITICAL issue-size conflict -> WRITE. No stored issue size, a stored
 * size owned by Chittorgarh or by no provenance row, a size outside that band, or an open
 * CRITICAL conflict -> leave the split blank (a value we cannot verify shows blank, never a guess). One kinds of open
 * conflict do not count: see `statedTotalRelease` (OD-298) and `sharePriceRelease` (OD-301).
 */

/**
 * The band dates from when the fill compared the report's NET issue amount (without the market maker's part) with a
 * gross or floor-priced size; a pair with that part added is also held to `WHOLE_ISSUE_TOLERANCE` (`wholeIssue`). Measured 16 Dec 2026 on the
 * public API over 430 stored splits: ratio (fresh + OFS) / issue size is 1.00 for 162 rows (159 of 161 mainboard),
 * 0.95 for 236 SME rows (market-maker reservation), 0.826 at the lowest and 1.114 at the highest (1 row).
 * The band accepts that spread and rejects a size that is far from the split (Kanohar read 1.50 against NSE).
 */
export const SPLIT_TO_SIZE_MIN = 0.80;
export const SPLIT_TO_SIZE_MAX = 1.05;

/** Sources whose issue size is an exchange or document value (or a person's decision), never a website's. */
export const VERIFIED_ISSUE_SIZE_SOURCES: ReadonlySet<string> = new Set(['NSE', 'BSE', 'DRHP', 'ADMIN']);

/**
 * OD-237 widening (coordinator ruling 17 Dec 2026 08:21 IST, option 2): a CHITTORGARH-owned size is itself no proof (it
 * is report 82's own total, the same report as the split). It counts as verified only when an INDEPENDENT stored reading
 * corroborates it: a SUPPLIED NSE/BSE/DRHP/DOC witness with a value on `field_sources.witnesses` for ipos.issueSize. The split is then judged against that reading with
 * the same band. No such reading -> blank/awaited.
 */
export interface IssueSizeWitness {
  source?: string | null;
  value?: unknown;
  outcome?: string | null;
  credited?: string | null;
  /** OD-261: set on the pre-open shares-offered reading, so it can be compared at the cap price. */
  floor?: number | null;
  cap?: number | null;
}

/** One unresolved CRITICAL `data_conflicts` row for `ipos.issueSize`, with the IPO's price band and anchor book. */
export interface OpenIssueSizeConflict {
  source1?: string | null; value1?: unknown; source2?: string | null; value2?: unknown;
  floor?: unknown; cap?: unknown;
  /** Read from the exchange's anchor report (never a website fill): shares allotted and rupees raised. */
  anchorShares?: unknown; anchorAmount?: unknown;
}

/** A total NSE or the final offer document (RHP or prospectus) states for this IPO. */
export interface StatedIssueTotal { source: 'NSE' | 'FINAL_DOCUMENT'; value: unknown }

export type SplitGuardVerdict = 'WRITE' | 'NO_ISSUE_SIZE' | 'ISSUE_SIZE_NOT_VERIFIED' | 'ISSUE_SIZE_CONFLICT' | 'SPLIT_OUTSIDE_ISSUE_SIZE_BAND';

export interface SplitGuardInput {
  issueSize: string | null | undefined;
  /** Provenance source of ipos.issueSize (null = no provenance row). */
  issueSizeSource: string | null | undefined;
  /** An unresolved CRITICAL data_conflicts row exists for ipos.issueSize. */
  openCriticalIssueSizeConflict: boolean;
  fresh: string | null | undefined;
  ofs: string | null | undefined;
  /** `field_sources.witnesses` of ipos.issueSize (the other answers seen besides the stored one). */
  issueSizeWitnesses?: ReadonlyArray<IssueSizeWitness> | null;
  /** A reserved part was added to a leg: the pair is the whole issue, so it must equal the stored size. */
  wholeIssue?: boolean;
  /** The open conflict rows behind `openCriticalIssueSizeConflict`; missing or empty = the flag blocks (OD-298). */
  openIssueSizeConflicts?: ReadonlyArray<OpenIssueSizeConflict> | null;
  statedIssueTotals?: ReadonlyArray<StatedIssueTotal> | null;
}

const num = (v: string | null | undefined): number | null => {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Witness source labels that are an exchange or document reading ('DOC' is the manifest code a document answer carries). A 'DOCUMENT_VALUE_STORED' credit has no value and may predate a later value change, so it never counts. */
const INDEPENDENT_WITNESS_SOURCES: ReadonlySet<string> = new Set(['NSE', 'BSE', 'DRHP', 'DOC']);

/** Independent readings of the issue size: SUPPLIED exchange/document values with a number. */
function independentSizes(i: SplitGuardInput): number[] {
  const out: number[] = [];
  for (const w of i.issueSizeWitnesses ?? []) {
    if (!w) continue;
    if (w.outcome != null && w.outcome !== 'SUPPLIED') continue;
    if (!w.source || !INDEPENDENT_WITNESS_SOURCES.has(w.source)) continue;
    const v = num(typeof w.value === 'number' || typeof w.value === 'string' ? String(w.value) : null);
    if (v !== null && v > 0) out.push(v);
  }
  return out;
}

/** Does fresh + OFS sit in the accepted band of this issue size? False also for a missing or non-numeric leg. */
export function splitInBand(fresh: string | null | undefined, ofs: string | null | undefined, issueSize: number): boolean {
  const f = num(fresh), o = num(ofs);
  return f !== null && o !== null && (f + o) / issueSize >= SPLIT_TO_SIZE_MIN && (f + o) / issueSize <= SPLIT_TO_SIZE_MAX;
}

/**
 * OD-261 blanking: does the fill's own pair contradict the stored size? An exchange-stored size is shares offered x
 * floor price, so it is only ever too small: a larger pair proves nothing against it.
 */
export function pairContradictsIssueSize(fresh: string | null | undefined, ofs: string | null | undefined, size: number, source: string | null | undefined): boolean {
  if (!(size > 0) || splitInBand(fresh, ofs, size)) return false;
  const exchange = source === 'NSE' || source === 'BSE';
  return !(exchange && (num(fresh) ?? 0) + (num(ofs) ?? 0) > size);
}

/** OD-261: how close the reading valued at the cap must be to the split total. */
export const CAP_MATCH_TOLERANCE = 0.005;

/** `data_conflicts` stores some readings with their JSON quotes ('"17683000.00"'). */
const amount = (v: unknown): number | null => (typeof v === 'number' || typeof v === 'string' ? num(String(v).replace(/"/g, '')) : null);

const sameAmount = (a: number, b: number) => Math.abs(a - b) <= b * WHOLE_ISSUE_TOLERANCE;

/**
 * OD-298 (amends OD-237, OD-261): BSE's figure is shares offered x floor price, from the open day without the anchor
 * portion, so it can sit far below the real total (Anjali Labtech 770 against 1,100 cr). An open conflict against it
 * stops counting only when ALL hold: NSE or the final document states the other side's total; fresh + OFS adds up to
 * that total; BSE's figure is lower. Returns that total, or null when the conflict still blocks.
 */
function statedTotalRelease(c: OpenIssueSizeConflict, i: SplitGuardInput): number | null {
  if ((c.source1 === 'BSE') === (c.source2 === 'BSE')) return null;
  const bse = amount(c.source1 === 'BSE' ? c.value1 : c.value2);
  const total = amount(c.source1 === 'BSE' ? c.value2 : c.value1);
  const f = num(i.fresh), o = num(i.ofs);
  if (bse === null || total === null || !(total > 0) || f === null || o === null) return null;
  const same = (v: number) => sameAmount(v, total);
  const stated = (i.statedIssueTotals ?? []).some((t) => {
    const v = amount(t.value);
    return v !== null && same(v);
  });
  return stated && same(f + o) && bse < total ? total : null;
}

const isExchange = (s: string | null | undefined) => s === 'NSE' || s === 'BSE';
/** How far a rupee reading divided by the floor price may sit from a whole number of shares. */
const WHOLE_SHARES_SLACK = 0.01;

/**
 * OD-301: an exchange's own figures, multiplied out, give the other side's total. The exchange reading is either a
 * share count (recorded as if it were rupees) or shares x floor price, which from the open day leaves the anchor
 * portion out. The total is backed when the page shows it and one of these gives it: the shares alone at a band price
 * (whole issue), the public and anchor shares at the cap (fixed share count), or the anchor rupees plus the public
 * book at the floor (fixed rupee size). A website never supplies any term, so it is at most the second witness.
 */
function sharePriceRelease(c: OpenIssueSizeConflict, i: SplitGuardInput): number | null {
  if (isExchange(c.source1) === isExchange(c.source2)) return null;
  const reading = amount(isExchange(c.source1) ? c.value1 : c.value2);
  const total = amount(isExchange(c.source1) ? c.value2 : c.value1);
  const page = num(i.issueSize), floor = amount(c.floor), cap = amount(c.cap);
  if (reading === null || total === null || page === null || floor === null || cap === null) return null;
  if (!(floor > 0 && cap >= floor && reading > 0 && reading < total && sameAmount(total, page))) return null;

  // Read as a share count: it must give the whole issue by itself.
  if (sameAmount(reading * cap, total) || sameAmount(reading * floor, total)) return total;

  const shares = reading / floor;
  if (Math.abs(shares - Math.round(shares)) > WHOLE_SHARES_SLACK) return null;
  if (sameAmount(shares * cap, total)) return total;

  const anchorShares = amount(c.anchorShares), anchorAmount = amount(c.anchorAmount);
  if (anchorShares === null || anchorAmount === null || !(anchorShares > 0)) return null;
  const anchorPrice = anchorAmount / anchorShares;
  if (anchorPrice < floor * (1 - WHOLE_ISSUE_TOLERANCE) || anchorPrice > cap * (1 + WHOLE_ISSUE_TOLERANCE)) return null;
  return sameAmount((shares + anchorShares) * cap, total) || sameAmount(reading + anchorAmount, total) ? total : null;
}

/** The reading is shares x floor; at the cap it is value x cap / floor. True when that equals the split total. */
function matchesAtCap(i: SplitGuardInput): boolean {
  const f = num(i.fresh), o = num(i.ofs);
  if (f === null || o === null || !(f + o > 0)) return false;
  return (i.issueSizeWitnesses ?? []).some((w) => {
    if (!w?.source || (w.source !== 'NSE' && w.source !== 'BSE') || !(Number(w.floor) > 0) || !(Number(w.cap) >= Number(w.floor))) return false;
    const atCap = (Number(w.value) * Number(w.cap)) / Number(w.floor);
    return Math.abs(atCap - (f + o)) <= CAP_MATCH_TOLERANCE * (f + o);
  });
}

/** Same 0.5% the page uses to show a split beside its issue size. */
export const WHOLE_ISSUE_TOLERANCE = 0.005;

export function decideSplitAgainstIssueSize(i: SplitGuardInput): SplitGuardVerdict {
  const size = num(i.issueSize);
  if (size === null || !(size > 0)) return 'NO_ISSUE_SIZE';
  if (!i.issueSizeSource) return 'ISSUE_SIZE_NOT_VERIFIED';
  const inBand = (base: number) => splitInBand(i.fresh, i.ofs, base);
  const ownerVerified = VERIFIED_ISSUE_SIZE_SOURCES.has(i.issueSizeSource);
  const conflicts = i.openCriticalIssueSizeConflict ? i.openIssueSizeConflicts ?? [] : [];
  const released = conflicts.map((c) => statedTotalRelease(c, i) ?? sharePriceRelease(c, i));
  const blocked = i.openCriticalIssueSizeConflict && (released.length === 0 || released.includes(null));
  // A released total is one an exchange or the final document backs, so it is itself an independent reading.
  const readings = ownerVerified ? [size] : [...independentSizes(i), ...(blocked ? [] : (released as number[]))];
  if (readings.length === 0) return 'ISSUE_SIZE_NOT_VERIFIED';
  if (blocked) return 'ISSUE_SIZE_CONFLICT';
  if (num(i.fresh) === null || num(i.ofs) === null) return 'SPLIT_OUTSIDE_ISSUE_SIZE_BAND';
  // OD-261: a reading (the exchange's shares offered x lower band, possibly net of anchor) can only be too small, so it
  // never verifies alone: the split must also fit the issue size the page shows.
  if (i.wholeIssue && Math.abs(Number(i.fresh) + Number(i.ofs) - size) > size * WHOLE_ISSUE_TOLERANCE) return 'SPLIT_OUTSIDE_ISSUE_SIZE_BAND';
  return (matchesAtCap(i) || readings.some(inBand)) && inBand(size) ? 'WRITE' : 'SPLIT_OUTSIDE_ISSUE_SIZE_BAND';
}

/** The fill's own stored pair, to be blanked with its provenance (OD-237 repair; OD-261 live fill). */
export interface OwnPairToBlank {
  ipoId: string;
  fresh: string;
  ofs: string;
  issueSize: string | null;
  issueSizeSource: string | null;
  verdict: Exclude<SplitGuardVerdict, 'WRITE'> | 'NET_OF_RESERVED_PART';
}
export interface OwnPairBlanker {
  blankOwnFreshOfsPair?(pair: OwnPairToBlank): Promise<'BLANKED' | 'HELD' | 'CHANGED'>;
}
