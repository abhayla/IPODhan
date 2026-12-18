// D12 + spec OD-34/35/68/70/85/89/177: match a source claim to one IPO row. Order (OD-89): CIN,
// each source's own offering key (OD-85), exchange symbol or scrip code, then exact folded name
// with open date. Every bind is re-checked against the row (OD-85): offering type, segment, open
// date within 180 days (OD-35), known price band. A failed re-check, no match or two matches
// HOLDs the claim; nothing is guessed. Whether a NO_MATCH creates a new row (OD-68, OD-88) is the
// caller's decision. Pure functions; not wired into any live code yet (W6 is the first caller).

export type SourceKeyType = 'BSE_IPO_NO' | 'CG_PAGE_ID' | 'NSE_ISSUE';
export type SourceKeyState = 'ACTIVE' | 'SUPERSEDED' | 'RELEASED' | 'DISPUTED';

export interface IpoIdentity {
  id: string;
  cin?: string | null;
  nseSymbol?: string | null;
  bseScripCode?: string | null;
  /** OD-85 offering-level keys; only ACTIVE and SUPERSEDED keys bind. */
  sourceKeys?: Array<{ type: SourceKeyType; value: string; state: SourceKeyState }>;
  name: string;
  offeringType?: string | null;
  segment?: string | null;
  /** ISO date YYYY-MM-DD */
  openDate?: string | null;
  priceMin?: number | null;
  priceMax?: number | null;
}

export interface IdentityClaim {
  cin?: string | null;
  nseSymbol?: string | null;
  bseScripCode?: string | null;
  sourceKeys?: Array<{ type: SourceKeyType; value: string }>;
  name?: string | null;
  offeringType?: string | null;
  segment?: string | null;
  openDate?: string | null;
  priceMin?: number | null;
  priceMax?: number | null;
}

export type MatchStep = 'CIN' | 'SOURCE_KEY' | 'SYMBOL' | 'NAME_OPEN_DATE';
export type HoldReason = 'NO_MATCH' | 'AMBIGUOUS' | 'IDENTIFIER_CONFLICT' | 'CIN_INVALID' | 'RECHECK_FAILED';

export type MatchResult =
  | { kind: 'MATCHED'; ipoId: string; by: MatchStep }
  | { kind: 'HOLD'; reason: HoldReason; candidates: string[] };

const CIN_FORMAT = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_OPEN_DATE_SHIFT_DAYS = 180; // OD-35, OD-68

export function normaliseCin(raw: string | null | undefined): string | null {
  const cin = raw?.replace(/\s+/g, '').toUpperCase() ?? '';
  return CIN_FORMAT.test(cin) ? cin : null;
}

const NAME_NOISE = /\b(private|pvt|limited|ltd|ipo|the)\b/g;

// Exact comparison after removing case, punctuation and company-form words (OD-68). No fuzzy
// matching: a typo twin must not match, it is held.
export function normaliseName(raw: string | null | undefined): string {
  return (raw ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(NAME_NOISE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normaliseCode(raw: string | null | undefined): string | null {
  const code = raw?.trim().toUpperCase();
  return code ? code : null;
}

function daysApart(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
}

const differs = (a: unknown, b: unknown) => a != null && b != null && a !== b;

// OD-85: every bind is re-checked against the row. An unknown value on either side is not a
// disagreement. A claim that fails this check is held, never written (OD-70: a later buyback,
// rights or OFS row is its own offering and must not take an IPO's claim, and the reverse).
export function bindsToOffering(claim: IdentityClaim, ipo: IpoIdentity): boolean {
  if (differs(claim.offeringType, ipo.offeringType)) return false;
  if (differs(claim.segment, ipo.segment)) return false;
  if (claim.openDate && ipo.openDate && daysApart(claim.openDate, ipo.openDate) > MAX_OPEN_DATE_SHIFT_DAYS) return false;
  const bandKnown = claim.priceMin != null && claim.priceMax != null && ipo.priceMin != null && ipo.priceMax != null;
  if (bandKnown && (claim.priceMin !== ipo.priceMin || claim.priceMax !== ipo.priceMax)) return false;
  return true;
}

function byCin(ipos: IpoIdentity[], cin: string): IpoIdentity[] {
  return ipos.filter((ipo) => normaliseCin(ipo.cin) === cin);
}

function bySourceKey(ipos: IpoIdentity[], claim: IdentityClaim): IpoIdentity[] {
  const wanted = claim.sourceKeys ?? [];
  return ipos.filter((ipo) =>
    (ipo.sourceKeys ?? []).some(
      (k) => (k.state === 'ACTIVE' || k.state === 'SUPERSEDED') && wanted.some((w) => w.type === k.type && w.value === k.value),
    ),
  );
}

function bySymbol(ipos: IpoIdentity[], claim: IdentityClaim): IpoIdentity[] {
  const nse = normaliseCode(claim.nseSymbol);
  const bse = normaliseCode(claim.bseScripCode);
  return ipos.filter(
    (ipo) => (nse && normaliseCode(ipo.nseSymbol) === nse) || (bse && normaliseCode(ipo.bseScripCode) === bse),
  );
}

// Name binds need both open dates (D12); the 180-day window is applied by bindsToOffering.
function byName(ipos: IpoIdentity[], claim: IdentityClaim): IpoIdentity[] {
  const name = normaliseName(claim.name);
  if (!name || !claim.openDate || !ISO_DATE.test(claim.openDate)) return [];
  return ipos.filter((ipo) => normaliseName(ipo.name) === name && !!ipo.openDate);
}

const hold = (reason: HoldReason, candidates: string[] = []): MatchResult => ({ kind: 'HOLD', reason, candidates });

export function matchIpo(claim: IdentityClaim, ipos: IpoIdentity[]): MatchResult {
  const rungs: Array<[MatchStep, IpoIdentity[]]> = [];
  if (claim.cin?.trim()) {
    const cin = normaliseCin(claim.cin);
    if (!cin) return hold('CIN_INVALID');
    rungs.push(['CIN', byCin(ipos, cin)]);
  }
  rungs.push(['SOURCE_KEY', bySourceKey(ipos, claim)], ['SYMBOL', bySymbol(ipos, claim)], ['NAME_OPEN_DATE', byName(ipos, claim)]);

  const passing: Array<[MatchStep, string[]]> = [];
  for (const [step, found] of rungs) {
    if (found.length === 0) continue;
    const ids = found.filter((ipo) => bindsToOffering(claim, ipo)).map((ipo) => ipo.id);
    if (ids.length === 0) return hold('RECHECK_FAILED', found.map((ipo) => ipo.id));
    passing.push([step, ids]);
  }
  if (passing.length === 0) return hold('NO_MATCH');
  const [step, ids] = passing[0];
  if (ids.length > 1) return hold('AMBIGUOUS', ids);
  // Every identifier the claim carries must agree; a CIN naming IPO A with a symbol naming IPO B
  // is a conflict, not a tie to break by rank.
  const all = [...new Set(passing.flatMap(([, found]) => found))];
  if (all.length > 1) return hold('IDENTIFIER_CONFLICT', all);
  return { kind: 'MATCHED', ipoId: ids[0], by: step };
}

export type DocumentCoverCheck =
  | { kind: 'READ' }
  | { kind: 'REFUSED'; reason: 'CIN_BELONGS_TO_OTHER_IPO'; otherIpoIds: string[] }
  | { kind: 'REFUSED'; reason: 'TARGET_IPO_MISSING'; otherIpoIds: [] };

const COVER_WINDOW_DAYS = 30; // OD-177 state 4

// A CIN's listing flag (L/U), industry code and company class (PTC to PLC on conversion, OD-177
// state 3) change over a company's life; state, incorporation year and registration number do not.
function cinRegistration(cin: string): string {
  return cin.slice(6, 8) + cin.slice(8, 12) + cin.slice(15);
}

type CompanyJudgement = 'SAME' | 'DIFFERENT';

// D12 order for "same company" between the target row and a row holding the document's CIN:
// a known CIN on both sides decides (the holder holds the document's CIN, so a different known
// target CIN means a different company whatever the names say); then a shared or conflicting
// exchange code; then the folded name, which must be non-empty. Anything undecided is DIFFERENT:
// a doubtful pair is held, never read (uncertain = hold).
function judgeSameCompany(target: IpoIdentity, holder: IpoIdentity): CompanyJudgement {
  const targetCin = normaliseCin(target.cin);
  const holderCin = normaliseCin(holder.cin);
  if (targetCin && holderCin) return cinRegistration(targetCin) === cinRegistration(holderCin) ? 'SAME' : 'DIFFERENT';
  const codes: Array<[string | null, string | null]> = [
    [normaliseCode(target.nseSymbol), normaliseCode(holder.nseSymbol)],
    [normaliseCode(target.bseScripCode), normaliseCode(holder.bseScripCode)],
  ];
  if (codes.some(([a, b]) => a && b && a !== b)) return 'DIFFERENT';
  if (codes.some(([a, b]) => a && b && a === b)) return 'SAME';
  const name = normaliseName(target.name);
  return name !== '' && name === normaliseName(holder.name) ? 'SAME' : 'DIFFERENT';
}

// OD-177 answer states for a document's printed cover CIN. Refused whole only when (4) another
// IPO row of a DIFFERENT company holds that CIN and opens within 30 days of this IPO. Every other
// state is READ: own CIN (1), no or malformed CIN (2), CIN held by no row (3), same company or
// more than 30 days apart or an open date unknown (5). "Same company" is judged by judgeSameCompany. The CIN lookup failing (6) is the caller's
// retry, not a result here. The Kanohar case: a Glass Wall advert printed Glass Wall's CIN.
export function checkDocumentCover(targetIpoId: string, coverCin: string | null | undefined, ipos: IpoIdentity[]): DocumentCoverCheck {
  const cin = normaliseCin(coverCin);
  const target = targetIpoId ? ipos.find((ipo) => ipo.id === targetIpoId) : undefined;
  // A document aimed at an IPO that is not in the list cannot be checked: refuse, never read it blind.
  if (!target) return { kind: 'REFUSED', reason: 'TARGET_IPO_MISSING', otherIpoIds: [] };
  if (!cin) return { kind: 'READ' };
  const holders = byCin(ipos, cin);
  if (holders.some((ipo) => ipo.id === targetIpoId)) return { kind: 'READ' };
  const others = holders.filter(
    (ipo) =>
      judgeSameCompany(target, ipo) === 'DIFFERENT' &&
      !!ipo.openDate && !!target.openDate &&
      daysApart(ipo.openDate, target.openDate) <= COVER_WINDOW_DAYS,
  );
  return others.length > 0
    ? { kind: 'REFUSED', reason: 'CIN_BELONGS_TO_OTHER_IPO', otherIpoIds: others.map((ipo) => ipo.id) }
    : { kind: 'READ' };
}
