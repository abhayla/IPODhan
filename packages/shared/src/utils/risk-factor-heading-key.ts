/**
 * Canonical risk-factor heading key — item 1 slice s6.
 *
 * ONE source of truth for turning an `ipo_risk_factors.heading` into the row's
 * identity. Lives beside `company-name-normalizer.ts` (the other row-key
 * normaliser, slices s1/s1b) and is exported once: `packages/shared` is
 * importable from BOTH `web` and `scraper` as `@ipodhan/shared/utils/...`, so
 * there is no module-layout reason for a web-side copy, and none exists. The
 * repo's byte-parallel-duplicate failure (web/lib/db/schema.ts) is exactly what
 * a second copy would reproduce.
 *
 * WHY the heading and not `seq`: `seq` is a position in the extracted array. A
 * DRHP and the later RHP commonly add, drop or reorder risk factors, so the
 * same fact lands at a different `seq` and any provenance keyed on it is
 * mis-attributed across the reorder. The heading's normalized CONTENT survives
 * reordering; a genuinely reworded heading becomes a new row, which is correct
 * (it is a different fact, not the same fact renumbered).
 */

import { createHash } from 'node:crypto';

/** Lowercase, strip punctuation/symbols, collapse whitespace, trim. */
export function normalizeHeading(heading: string | null | undefined): string {
  return (heading ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The row key: first 16 hex characters of sha256 over the normalized heading.
 *
 * Junk fallback: a heading that is non-empty but normalizes to '' (pure
 * punctuation, e.g. "---") would otherwise hash to ONE constant, making every
 * junk heading on an IPO the same row. It is hashed over the TRIMMED RAW
 * heading instead — stable across re-extractions (it depends only on the
 * heading, never on a row id or a timestamp, which a delete-then-insert write
 * path regenerates), and it cannot change any non-junk key. Mirrors the junk
 * path in `rowKeyForName`.
 *
 * Returns null when the heading carries no content at all — such a row is not a
 * risk factor and must not be written.
 */
export function headingHashForRiskFactor(heading: string | null | undefined): string | null {
  const normalized = normalizeHeading(heading);
  const source = normalized !== '' ? normalized : (heading ?? '').trim();
  if (source === '') return null;
  return createHash('sha256').update(source).digest('hex').slice(0, 16);
}

// The shapes of a table row. A percentage alone is not an amount, so "about 27% - 42%" stays text.
const AMOUNT = String.raw`(?:\(?\d[\d,]*\.\d+\)?\*?|\d{1,3}(?:,\d{2,3})+)`;
const DASH = String.raw`[-–—]`;
const PERCENT = String.raw`\(?\d[\d,]*(?:\.\d+)?\)?%`;
const CELLS = new RegExp(
  String.raw`(?:^|\s)(?:${AMOUNT}\s+(?:${AMOUNT}|${DASH}|${PERCENT})|(?:${DASH}|${PERCENT})\s+${AMOUNT}|${DASH}\s+${DASH})(?=\s|$)`
);
const DATE = String.raw`(?:\d{1,2}[./-]\d{1,2}[./-]\d{4}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s*\d{4})`;
const TWO_DATES = new RegExp(String.raw`${DATE}\s+${DATE}`, 'i');
/** "3,500 Anushree Prabhu", "35 September 16, 2026": a real heading that opens with a figure prints "%" on it. */
const OPENS_WITH_NUMBER = /^\(?[\d,.]+\)?\s+(?=[A-Z(₹])/;
/** "between 1,200.50 - 1,300.00 million" is a range in a sentence, not two cells. */
const RANGE = new RegExp(String.raw`${AMOUNT}\s*${DASH}\s*${AMOUNT}(?=\s+[a-z])`, 'g');
const MONTH_AFTER_NUMBER =
  /^\(?[\d,.]+\)?\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\b/;
const DATE_THEN_NUMBER = new RegExp(String.raw`${DATE}\s+\(?\d[\d,]*\)?(?:\s|$)`, 'i');
/** The chapter's opening notes on materiality are numbered like risk factors and are not ones. */
const MATERIALITY_NOTE =
  /^some (?:events|risks) (?:may not be material|may (?:not )?have (?:a )?material impact|may have (?:a )?material)/i;
/** A table that follows a real heading starts after its first sentence, so only the opening words count. */
const OPENING_WORDS = 40;
const SENTENCE_END = /[.?!…]["”’)]*$/;
const VERB =
  /\b(?:is|are|was|were|be|been|being|has|have|had|may|might|could|can|cannot|will|would|shall|should|do|does|did|not|depend\w*|require\w*|rely|relies|derive\w*|operate\w*|involve\w*|expos\w*|subject|affect\w*|impact\w*|adversely|face\w*|intend\w*)\b/i;

/**
 * Whether stored text can be a risk factor's heading. A table row or a stray fragment is not, and is
 * blanked: never written, never shown.
 */
export function isRiskHeading(heading: string | null | undefined): boolean {
  const text = (heading ?? '').trim();
  // A sentence cut at an abbreviation ("Mr.", "U.S."), or a lettered list item ("Trade payables a.").
  if (text === '' || /^[A-Za-z.]{0,4}\.$/.test(text) || /\s[a-z]\.$/.test(text)) return false;
  const opening = text.split(/\s+/).slice(0, OPENING_WORDS).join(' ').replace(RANGE, 'range');
  // "15 Directors of our Group Companies have resigned." is a sentence; "3,500 Anushree Prabhu" is not.
  const counted = SENTENCE_END.test(text) && VERB.test(opening) && !MONTH_AFTER_NUMBER.test(text);
  if ((OPENS_WITH_NUMBER.test(text) && !counted) || CELLS.test(opening) || MATERIALITY_NOTE.test(text)) return false;
  // A heading at the column's length was cut there; two dates side by side in a whole sentence are text.
  if (SENTENCE_END.test(text) || text.length >= 480) return true;
  if (TWO_DATES.test(opening) || DATE_THEN_NUMBER.test(opening)) return false;
  if (/(?:\d(?:,\d{2,3})+|\bNil)$/.test(text)) return false;
  // Cut off without a sentence end: a long heading has a verb or no figures; a row of filing forms,
  // dates or addresses has figures and no verb.
  return VERB.test(text) || text.split(/\s+/).filter((word) => /\d/.test(word)).length < 2;
}
