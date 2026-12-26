/**
 * OD-180 for the report-82 fresh/OFS fill: until an IPO lists, Chittorgarh may replace its OWN earlier
 * fresh and OFS pair with a newer read. Pure: the job and the tests call the same function.
 *
 * Answer states (OD-180, OD-60, OD-75): replace only while UPCOMING/OPEN/CLOSED; from LISTED on (or any
 * other / unknown status) keep the value and record an OD-75 own-change row; a null, empty or non-positive
 * report total abstains; a zero leg abstains only when it differs from the stored leg.
 */

export type RefreshVerdict = 'REFRESH' | 'KEEP_LISTED' | 'KEEP';

/** Lineage methods of a pair this fill wrote itself: it may refresh, correct or blank these, and nothing else. */
export const OWN_SPLIT_METHODS = ['CHITTORGARH_REPORT_82', 'CHITTORGARH_DETAIL_RESERVED_PART'] as const;
export const OWN_SPLIT_METHODS_SQL = OWN_SPLIT_METHODS.map((m) => `'${m}'`).join(', ');

export const REFRESHABLE_STATUSES: ReadonlySet<string> = new Set(['UPCOMING', 'OPEN', 'CLOSED']);
/** Same tolerance as fillFreshOfsIfNull: 0.5% of the report total. */
export const SPLIT_TOLERANCE = 0.005;

export interface RefreshInput {
  stored: { fresh: string | null; ofs: string | null };
  report: { fresh: string | null; ofs: string | null };
  status: string | null | undefined;
  /** Both stored legs have current provenance CHITTORGARH + one of OWN_SPLIT_METHODS. */
  ownFill: boolean;
}

function num(v: string | null | undefined): number | null {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function shouldRefreshOwnSplit(i: RefreshInput): RefreshVerdict {
  if (!i.ownFill) return 'KEEP';
  const sf = num(i.stored.fresh), so = num(i.stored.ofs);
  const rf = num(i.report.fresh), ro = num(i.report.ofs);
  if (sf === null || so === null || rf === null || ro === null) return 'KEEP';
  const total = rf + ro;
  if (!(total > 0) || rf < 0 || ro < 0) return 'KEEP';
  const tol = SPLIT_TOLERANCE * total;
  const freshDiffers = Math.abs(sf - rf) > tol;
  const ofsDiffers = Math.abs(so - ro) > tol;
  if (!freshDiffers && !ofsDiffers) return 'KEEP';
  // A zero report leg that differs from the stored leg is "no answer" (OD-60), not a revision to zero.
  if ((rf === 0 && freshDiffers) || (ro === 0 && ofsDiffers)) return 'KEEP';
  return i.status && REFRESHABLE_STATUSES.has(i.status) ? 'REFRESH' : 'KEEP_LISTED';
}

export type NetPairVerdict = 'NOT_NET' | 'CORRECT' | 'KEEP_LISTED';

/**
 * Did the fill store its own pair NET of the reserved (market maker) part? Such a pair falls short of the
 * report's total. It is a wrong figure, not an older reading, so it is corrected (replaced when the full figure
 * is proven, else blanked). The live cycle does this until the IPO lists (OD-180); a LISTED row is corrected
 * only by the repair run (`repair`).
 */
export function decideNetOwnPair(i: {
  ownFill: boolean; stored: { fresh: string | null; ofs: string | null }; totalIssue: string;
  status: string | null | undefined; repair: boolean;
  /** The report row's legs leave a reserved part out; without one a short pair is an ordinary revision. */
  reservedPart: boolean;
}): NetPairVerdict {
  const f = num(i.stored.fresh), o = num(i.stored.ofs), total = num(i.totalIssue);
  if (!i.reservedPart || !i.ownFill || f === null || o === null || total === null || f + o >= total * (1 - SPLIT_TOLERANCE)) return 'NOT_NET';
  return i.repair || (i.status && REFRESHABLE_STATUSES.has(i.status)) ? 'CORRECT' : 'KEEP_LISTED';
}
