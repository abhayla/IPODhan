/**
 * Decision for the "fabricated face value 10" class (E-listed-face-value-10).
 *
 * RCA: until W-02 (4c6deae0, d4320008, 2026-09-02) the create path and the NSE transform wrote `faceValue || 10`
 * when a source printed none, so a row created before that date holds 10 whatever the offer document says. The
 * writers are gone from the live path; the stored rows are not corrected by any plan walk because MAINBOARD
 * ranks DOC, BSE, NSE for face value and a LISTED IPO has no exchange board row to re-ask.
 *
 * The decision is shared by the live reader and the repair tool: a stored 10 is replaced only by a value the
 * IPO's own Chittorgarh page prints, and only one of the equity denominations (OD-62: never round).
 */
export const EQUITY_FACE_VALUES: readonly number[] = [1, 2, 5, 10];

export type FabricatedFaceValueDecision =
  | { action: 'replace'; to: number }
  | { action: 'keep'; reason: string }
  | { action: 'clear'; reason: string };

export function decideFabricatedFaceValue(input: {
  stored: number | null;
  storedSource: string | null;
  printed: number | null;
}): FabricatedFaceValueDecision {
  const { stored, storedSource, printed } = input;
  if (stored !== 10) return { action: 'keep', reason: 'stored value is not the fabricated default 10' };
  if (storedSource === 'ADMIN') return { action: 'keep', reason: 'an admin set this value' };
  if (printed === null) return { action: 'keep', reason: 'the IPO page prints no face value' };
  if (printed === 10) return { action: 'keep', reason: 'the IPO page also prints 10' };
  if (!EQUITY_FACE_VALUES.includes(printed)) {
    // A stored 10 the page contradicts is never kept, and a value outside the set is never written or rounded (OD-62):
    // the field is cleared so readers see it awaited (coordinator ruling, 2026-12-18; Tempsens prints 4).
    return { action: 'clear', reason: `the IPO page prints ${printed}, outside {1,2,5,10}: the stored 10 is cleared, ${printed} is not written` };
  }
  return { action: 'replace', to: printed };
}
