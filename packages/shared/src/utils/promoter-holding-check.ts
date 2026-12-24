/**
 * OD-308: a stored promoter holding with no proven basis stays on the page until its comparison has failed. The
 * scraper writes the verdict onto the value's own provenance row; the web only reads it.
 */
export const PROMOTER_HOLDING_BASIS = 'PROMOTER_AND_GROUP';

export type HoldingVerdict = 'AGREES' | 'DIFFERS' | 'NO_PAGE' | 'PENDING';

export interface HoldingCheckMark {
  verdict: HoldingVerdict;
  /** The stored value the verdict was reached on; a later value is a new question. */
  value: string;
  tries: number;
  compared: number | null;
  url: string | null;
  at: string;
}

export function holdingMarkFor(lineage: unknown, storedValue: unknown): HoldingCheckMark | null {
  const mark = (lineage as { holdingCheck?: HoldingCheckMark } | null | undefined)?.holdingCheck;
  return mark && Number(mark.value) === Number(storedValue) ? mark : null;
}

export const isHoldingProven = (lineage: unknown): boolean =>
  (lineage as { basis?: unknown } | null | undefined)?.basis === PROMOTER_HOLDING_BASIS;

/** True only for a value whose own comparison failed. */
export function isHoldingRefuted(lineage: unknown, storedValue: unknown): boolean {
  const verdict = holdingMarkFor(lineage, storedValue)?.verdict;
  return !isHoldingProven(lineage) && (verdict === 'DIFFERS' || verdict === 'NO_PAGE');
}
