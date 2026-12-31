/**
 * "Promoter holding" means promoter plus promoter group. A stored percentage is blanked only when its own comparison
 * failed (OD-308); an unchecked one stays, so a release never blanks every page at once. When the verdicts cannot
 * be read at all, a refused figure cannot be told apart, so the holding is blank.
 *
 * OD-316: the post-issue figure is stricter. It comes from offer documents only, and an unproven stored one (often
 * a website's own calculation) is not shown.
 */
import { isHoldingProven, isHoldingRefuted } from '@ipodhan/shared/utils/promoter-holding-check';

const COLUMNS = ['promoterHoldingPreIssue', 'promoterHoldingPostIssue'] as const;

export interface HoldingProvenance {
  fieldName: string;
  source: string;
  dataLineage?: unknown;
}

/** The verdicts, or null when the read failed (logged with its cause). */
export async function readHoldingProvenance(
  load: () => Promise<readonly HoldingProvenance[]>,
  context: object,
  log: { error(o: object, m: string): void }
): Promise<readonly HoldingProvenance[] | null> {
  try {
    return await load();
  } catch (error) {
    const err = error as Error & { cause?: { message?: string; code?: string } };
    log.error(
      { ...context, err: err.message, cause: err.cause?.message, code: err.cause?.code },
      'promoter holding source read failed: holding shown blank'
    );
    return null;
  }
}

export function withPromoterHoldingBasis<T extends object>(
  financialData: T | null,
  provenance: readonly HoldingProvenance[] | null
): T | null {
  if (!financialData) return financialData;
  const next: Record<string, unknown> = { ...(financialData as Record<string, unknown>) };
  for (const column of COLUMNS) {
    if (provenance === null) {
      if (column in next) next[column] = null;
      continue;
    }
    const row = provenance.find((p) => p.fieldName === column);
    if (row?.source === 'ADMIN') continue;
    // OD-308: a website's figure is never shown, even before the offer document is read again.
    if (row?.source === 'CHITTORGARH' && column in next) next[column] = null;
    const unprovenPost = column === 'promoterHoldingPostIssue' && !isHoldingProven(row?.dataLineage);
    if (column in next && (unprovenPost || (row && isHoldingRefuted(row.dataLineage, next[column])))) next[column] = null;
  }
  return next as T;
}

/** Which columns the documents prove as promoter plus promoter group: only those may be labelled so. */
export function provenHolding(provenance: readonly HoldingProvenance[] | null) {
  const proven = (column: (typeof COLUMNS)[number]) =>
    isHoldingProven(provenance?.find((p) => p.fieldName === column && p.source !== 'ADMIN')?.dataLineage);
  return { preIssueProven: proven('promoterHoldingPreIssue'), postIssueProven: proven('promoterHoldingPostIssue') };
}

export function hasAnyHolding(financialData: object | null): boolean {
  const row = financialData as Record<string, unknown> | null;
  return COLUMNS.some((column) => Boolean(row?.[column]));
}

export interface AdvertHoldingRow {
  pricingEvent: string;
  holdingPostPctAtFloor: string | null;
  holdingPostPctAtCap: string | null;
  priceFloor?: string | null;
  priceCap?: string | null;
}

export interface HoldingRange {
  floorPct: number;
  capPct: number;
}

/**
 * 2B.15: the price band advert's holding after the issue at both ends of the band. Shown only when the stored
 * pair carries the reader's post-issue capital proof (both ends equal to the recorded ones), and only until the
 * price is fixed, unless both ends are the same figure. Anything else is null: blank, with the card's reason.
 */
export function advertHoldingRange(
  rows: readonly AdvertHoldingRow[],
  provenance: readonly HoldingProvenance[] | null,
  priceFixed: boolean,
  band: { floor: string | number | null; cap: string | number | null }
): HoldingRange | null {
  const row = rows.find((r) => r.pricingEvent === 'PRICE_BAND_AD');
  if (!row || row.holdingPostPctAtFloor === null || row.holdingPostPctAtCap === null) return null;
  // An advert for another price band (a revised issue) says nothing about this one.
  const other = (stored: string | null | undefined, current: string | number | null) =>
    stored != null && current != null && Number(stored) !== Number(current);
  if (other(row.priceFloor, band.floor) || other(row.priceCap, band.cap)) return null;
  const floorPct = Number(row.holdingPostPctAtFloor);
  const capPct = Number(row.holdingPostPctAtCap);
  const proof = (
    provenance?.find((p) => p.fieldName === 'PRICE_BAND_AD')?.dataLineage as
      | { advertHoldingPost?: { floor?: number; cap?: number } }
      | null
      | undefined
  )?.advertHoldingPost;
  if (!proof || proof.floor !== floorPct || proof.cap !== capPct) return null;
  return priceFixed && floorPct !== capPct ? null : { floorPct, capPct };
}
