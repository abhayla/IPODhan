// D12: match a source claim to one IPO. Order: CIN, then exchange symbol or scrip code, then
// normalised name plus open date. No match or two matches = HOLD for review, never a guess.
// Pure functions; not wired into any live code yet (W6 is the first caller).

export interface IpoIdentity {
  id: string;
  cin?: string | null;
  nseSymbol?: string | null;
  bseScripCode?: string | null;
  name: string;
  /** ISO date YYYY-MM-DD */
  openDate?: string | null;
}

export interface IdentityClaim {
  cin?: string | null;
  nseSymbol?: string | null;
  bseScripCode?: string | null;
  name?: string | null;
  openDate?: string | null;
}

export type MatchStep = 'CIN' | 'SYMBOL' | 'NAME_OPEN_DATE';
export type HoldReason = 'NO_MATCH' | 'AMBIGUOUS' | 'IDENTIFIER_CONFLICT' | 'CIN_INVALID';

export type MatchResult =
  | { kind: 'MATCHED'; ipoId: string; by: MatchStep }
  | { kind: 'HOLD'; reason: HoldReason; candidates: string[] };

const CIN_FORMAT = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function normaliseCin(raw: string | null | undefined): string | null {
  const cin = raw?.replace(/\s+/g, '').toUpperCase() ?? '';
  return CIN_FORMAT.test(cin) ? cin : null;
}

const NAME_NOISE = /\b(private|pvt|limited|ltd|ipo|the)\b/g;

// Exact comparison after removing case, punctuation and company-form words. No fuzzy matching:
// a typo twin ("Kanohar Packaging" vs "Kanohar Packagings") must not match, it is held.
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

function idsOf(ipos: IpoIdentity[], test: (ipo: IpoIdentity) => boolean): string[] {
  return ipos.filter(test).map((ipo) => ipo.id);
}

function byCin(ipos: IpoIdentity[], cin: string): string[] {
  return idsOf(ipos, (ipo) => normaliseCin(ipo.cin) === cin);
}

function bySymbol(ipos: IpoIdentity[], claim: IdentityClaim): string[] {
  const nse = normaliseCode(claim.nseSymbol);
  const bse = normaliseCode(claim.bseScripCode);
  const found = new Set<string>();
  for (const ipo of ipos) {
    if (nse && normaliseCode(ipo.nseSymbol) === nse) found.add(ipo.id);
    if (bse && normaliseCode(ipo.bseScripCode) === bse) found.add(ipo.id);
  }
  return [...found];
}

function byNameAndDate(ipos: IpoIdentity[], claim: IdentityClaim): string[] {
  const name = normaliseName(claim.name);
  const date = claim.openDate ?? '';
  if (!name || !ISO_DATE.test(date)) return [];
  return idsOf(ipos, (ipo) => normaliseName(ipo.name) === name && ipo.openDate === date);
}

const hold = (reason: HoldReason, candidates: string[] = []): MatchResult => ({ kind: 'HOLD', reason, candidates });

export function matchIpo(claim: IdentityClaim, ipos: IpoIdentity[]): MatchResult {
  const steps: Array<[MatchStep, string[]]> = [];
  if (claim.cin?.trim()) {
    const cin = normaliseCin(claim.cin);
    if (!cin) return hold('CIN_INVALID');
    steps.push(['CIN', byCin(ipos, cin)]);
  }
  steps.push(['SYMBOL', bySymbol(ipos, claim)]);
  steps.push(['NAME_OPEN_DATE', byNameAndDate(ipos, claim)]);

  // Every identifier the claim carries must agree. A CIN that names IPO A while the symbol
  // names IPO B is a conflict, not a tie to break by rank.
  const hits = steps.filter(([, ids]) => ids.length > 0);
  const all = [...new Set(hits.flatMap(([, ids]) => ids))];
  if (hits.length === 0) return hold('NO_MATCH');
  const first = hits[0];
  if (first[1].length > 1) return hold('AMBIGUOUS', first[1]);
  if (all.length > 1) return hold('IDENTIFIER_CONFLICT', all);
  return { kind: 'MATCHED', ipoId: first[1][0], by: first[0] };
}

export type DocumentCoverCheck =
  | { kind: 'OK' }
  | { kind: 'REFUSED'; reason: 'CIN_BELONGS_TO_OTHER_IPO'; otherIpoIds: string[] }
  | { kind: 'HOLD'; reason: 'CIN_MISMATCH' | 'CIN_INVALID' };

// D12: a document whose cover CIN belongs to another IPO is refused (the Kanohar case: Glass
// Wall's RHP read into Kanohar). A document with no cover CIN passes this check; other rungs apply.
export function checkDocumentCover(targetIpoId: string, coverCin: string | null | undefined, ipos: IpoIdentity[]): DocumentCoverCheck {
  if (!coverCin?.trim()) return { kind: 'OK' };
  const cin = normaliseCin(coverCin);
  if (!cin) return { kind: 'HOLD', reason: 'CIN_INVALID' };
  const owners = byCin(ipos, cin);
  if (owners.includes(targetIpoId)) return owners.length === 1 ? { kind: 'OK' } : { kind: 'HOLD', reason: 'CIN_MISMATCH' };
  if (owners.length > 0) return { kind: 'REFUSED', reason: 'CIN_BELONGS_TO_OTHER_IPO', otherIpoIds: owners };
  return { kind: 'HOLD', reason: 'CIN_MISMATCH' };
}
