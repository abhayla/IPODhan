/**
 * OD-180 for the report-82 fresh/OFS fill: until an IPO lists, Chittorgarh may replace its OWN earlier
 * fresh and OFS pair with a newer read. Pure: the job and the tests call the same function.
 *
 * Answer states (OD-180, OD-60, OD-75): replace only while UPCOMING/OPEN/CLOSED; from LISTED on (or any
 * other / unknown status) keep the value and record an OD-75 own-change row; a null, empty or non-positive
 * report total abstains; a zero leg abstains only when it differs from the stored leg.
 */

export type RefreshVerdict = 'REFRESH' | 'KEEP_LISTED' | 'KEEP';

export const REFRESHABLE_STATUSES: ReadonlySet<string> = new Set(['UPCOMING', 'OPEN', 'CLOSED']);
/** Same tolerance as fillFreshOfsIfNull: 0.5% of the report total. */
export const SPLIT_TOLERANCE = 0.005;

export interface RefreshInput {
  stored: { fresh: string | null; ofs: string | null };
  report: { fresh: string | null; ofs: string | null };
  status: string | null | undefined;
  /** Both stored legs have current provenance CHITTORGARH + lineage CHITTORGARH_REPORT_82. */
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
