/**
 * Whose is a document whose bytes are stored on two IPOs? (OD-177 / OD-196, class
 * `document-of-another-ipo-read-onto-this-ipo`; tracker rows E-fl-otherdoc, A11.)
 *
 * The nightly floor check `d_document_of_another_ipo` has a leg that sees the same sha256 active on
 * two IPOs of different companies opening within TWIN_OPEN_WINDOW_DAYS. Bytes alone do not say which
 * IPO owns them, so this decides from what the stored cover pages print, with the same two rules
 * the live path uses:
 *   - a printed CIN is another IPO's stored CIN (`otherIpoOwningDocument`, the OD-177 guard), or
 *   - no CIN is printed and the cover names the OTHER company and not this one
 *     (`coverNamesCompany`, the OD-196 download check, all of the name must appear).
 * Everything else is UNDECIDED and is listed, never repaired.
 */
import { readCins } from './document-identity-binding.js';
import { coverNamesCompany } from './document-download-verifier.js';
import type { GuardIpo } from './document-other-ipo-guard.js';

/** A name this short folds to a few letters that match any cover: refusing to judge is correct. */
const MIN_NAME_LETTERS = 10;

export type SharedBytesVerdict =
  | { verdict: 'FOREIGN'; by: 'cin' | 'cover_name'; reason: string }
  | { verdict: 'UNDECIDED'; reason: string };

const normalizeCin = (cin: string | null | undefined): string | null => {
  const cleaned = (cin ?? '').replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9]{21}$/.test(cleaned) ? cleaned : null;
};
const nameLetters = (name: string | null | undefined): number => (name ?? '').replace(/[^a-z0-9]/gi, '').length;

/**
 * Is the document stored on `ipo` the other IPO's? `coverText` is the stored text of the first cover
 * pages of either copy (the bytes are identical); null or blank means no text was stored.
 */
export function decideSharedBytesOwner(args: { ipo: GuardIpo; other: GuardIpo; coverText: string | null }): SharedBytesVerdict {
  const { ipo, other } = args;
  const cover = (args.coverText ?? '').trim();
  if (cover === '') return { verdict: 'UNDECIDED', reason: 'no page text stored for either copy (scanned or purged)' };

  const mine = normalizeCin(ipo.cin);
  const theirs = normalizeCin(other.cin);
  const printed = readCins(cover);
  if (printed.length > 0) {
    const names = (c: string | null) => c !== null && printed.includes(c);
    if (names(theirs) && !names(mine)) return { verdict: 'FOREIGN', by: 'cin', reason: `cover prints ${theirs}, ${other.slug ?? other.id}'s CIN, not ${mine ?? 'none'}` };
    if (names(mine) && !names(theirs)) return { verdict: 'UNDECIDED', reason: `cover prints this IPO's own CIN ${mine}: this copy is the owner` };
    return { verdict: 'UNDECIDED', reason: `cover prints ${printed.join(', ')}: ${names(mine) ? 'both IPOs' : 'neither IPO'}` };
  }

  if (nameLetters(ipo.companyName) < MIN_NAME_LETTERS || nameLetters(other.companyName) < MIN_NAME_LETTERS) {
    return { verdict: 'UNDECIDED', reason: 'no CIN printed and a company name is too short to match a cover by' };
  }
  const namesOther = coverNamesCompany(cover, other.companyName ?? '');
  const namesThis = coverNamesCompany(cover, ipo.companyName ?? '');
  if (namesOther && !namesThis) return { verdict: 'FOREIGN', by: 'cover_name', reason: `no CIN printed; the cover names ${other.companyName}, not ${ipo.companyName}` };
  return { verdict: 'UNDECIDED', reason: `no CIN printed; cover names ${namesOther ? 'both companies' : namesThis ? 'this company only' : 'neither company'}` };
}
