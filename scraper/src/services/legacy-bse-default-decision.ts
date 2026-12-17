/**
 * Legacy BSE default values (row E-legacy-bse-defaults, from E-l2-backfill-placeholders).
 *
 * The retired BSE list/backfill path stored defaults it did not read: lot 100, segment MAINBOARD, a whole-crore size
 * (AAA Technologies on prod: MAINBOARD, lot 100, 10.00 Cr; Chittorgarh: NSE SME, lot 3,000, 10.23 Cr). The live path
 * no longer writes them (bse-scraper.ts leaves lotSize undefined; detectSegmentFromExchange returns null with no
 * exchange text), so only stored rows remain. This pure function is the ONE decision the repair uses, so it cannot
 * disagree with a future live check. It only ever answers BLANK or KEEP; a blank reopens the field so the normal
 * consolidator (Chittorgarh, NSE, documents) decides the value.
 *
 * The ANCHOR is provenance: the lot is BSE-written with no lineage, witness or verdict AND equals the default 100.
 * Segment and size are blanked only together with an anchored lot (the same BSE burst wrote them). A size or a
 * round number is never the only reason; it only narrows. A second source anywhere on the offer facts vetoes all:
 *  - lot: stored 100, provenance BSE, no lineage, no witnesses, no verdict.
 *  - segment (bundle only): stored MAINBOARD, no provenance row (the consolidator never wrote it), and a size under
 *    SEGMENT_PROOF_MIN_SIZE (narrowing).
 *  - issue size (bundle only): BSE-sourced, uncorroborated, whole crore (narrowing).
 *  - veto: any field_sources row of lot, segment, size or price band whose source is neither BSE nor absent.
 * Admin, held, hidden and write-locked values are skipped by the caller before this runs.
 */
export type LegacyField = 'lotSize' | 'segment' | 'issueSize';
export type LegacyVerdict = 'BLANK' | 'KEEP';

/** Rupees. Any stored size at or above this proves MAINBOARD (the largest SME issues are well under it). */
export const SEGMENT_PROOF_MIN_SIZE = 3_000_000_000;
const CRORE = 10_000_000;

export interface Provenance {
  /** null = no field_sources row for the field. */
  source: string | null;
  hasLineage: boolean;
  hasWitnesses: boolean;
  verdict: string | null;
}

function uncorroboratedBse(p: Provenance): boolean {
  return p.source === 'BSE' && !p.hasLineage && !p.hasWitnesses && !p.verdict;
}

export function decideLegacyLot(lotSize: number | null, p: Provenance, otherSourceOnOfferFacts = false): LegacyVerdict {
  return lotSize === 100 && uncorroboratedBse(p) && !otherSourceOnOfferFacts ? 'BLANK' : 'KEEP';
}

export function decideLegacySegment(segment: string | null, issueSize: string | null, p: Provenance, lotAnchored: boolean): LegacyVerdict {
  if (!lotAnchored || segment !== 'MAINBOARD' || p.source !== null) return 'KEEP';
  const size = issueSize == null ? 0 : Number(issueSize);
  return Number.isFinite(size) && size >= SEGMENT_PROOF_MIN_SIZE ? 'KEEP' : 'BLANK';
}

export function decideLegacyIssueSize(issueSize: string | null, p: Provenance, bundleBlanked: boolean): LegacyVerdict {
  if (!bundleBlanked || issueSize == null || !uncorroboratedBse(p)) return 'KEEP';
  const n = Number(issueSize);
  return Number.isFinite(n) && n > 0 && n % CRORE === 0 ? 'BLANK' : 'KEEP';
}
