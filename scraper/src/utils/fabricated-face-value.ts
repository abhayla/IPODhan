/**
 * Decision for the "fabricated face value 10" class (E-listed-face-value-10).
 *
 * RCA: until W-02 (4c6deae0, d4320008, 2026-09-02) the create path and the NSE transform wrote `faceValue || 10`
 * when a source printed none, so a row created before that date holds 10 whatever the offer document says. The
 * writers are gone from the live path; the stored rows are not corrected by any plan walk because MAINBOARD
 * ranks DOC, BSE, NSE for face value and a LISTED IPO has no exchange board row to re-ask.
 *
 * The repair tool calls this decision (no live reader needs it: no writer of the sentinel is left): a stored 10 is replaced only by a value the
 * IPO's own Chittorgarh page prints, and only a value the face-value rule accepts (OD-62: never round).
 */
export const MIN_FACE_VALUE = 1;
export const MAX_FACE_VALUE = 10;

/**
 * The one face-value rule for every reader and writer (OD-260): a whole rupee from 1 to 10. It was the list
 * {1,2,5,10}, which refused the real Rs 4 of Tempsens Instruments. Above 10 is a misread price, never a face
 * value here; a decimal is refused, never rounded (OD-62: `ipos.face_value` is an integer column).
 */
export const isEquityFaceValue = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= MIN_FACE_VALUE && v <= MAX_FACE_VALUE;

export const FACE_VALUE_RULE_TEXT = `a whole rupee from ${MIN_FACE_VALUE} to ${MAX_FACE_VALUE}`;

/**
 * Sources whose stored 10 may be the old `|| 10` default: the aggregators and exchanges the retired writers ran under, or
 * no provenance row at all. A 10 that an ADMIN, a filing (DRHP, RHP, PROSPECTUS, price band advert) or any other source
 * set is a deliberate claim and is kept (OD-184, OD-218: a document or an admin outranks a page).
 */
export const FABRICATING_SOURCES: readonly (string | null)[] = [null, 'CHITTORGARH', 'NSE', 'BSE', 'MONEYCONTROL'];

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
  if (!FABRICATING_SOURCES.includes(storedSource)) return { action: 'keep', reason: `source ${storedSource} set this value on purpose` };
  if (printed === null) return { action: 'keep', reason: 'the IPO page prints no face value' };
  if (printed === 10) return { action: 'keep', reason: 'the IPO page also prints 10' };
  if (!isEquityFaceValue(printed)) {
    // A stored 10 the page contradicts is never kept, and a value outside the rule is never written or rounded
    // (OD-62): the field is cleared so readers see it awaited (coordinator ruling, 2026-12-18).
    return { action: 'clear', reason: `the IPO page prints ${printed}, not ${FACE_VALUE_RULE_TEXT}: the stored 10 is cleared, ${printed} is not written` };
  }
  return { action: 'replace', to: printed };
}
