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
 * Everything else is UNDECIDED and is listed, never repaired, except a pair with no cover text at all:
 * OD-222 (amends OD-208) decides that one from the stored page text of each IPO's OTHER documents,
 * `decideByValueEvidence` below.
 */
import { readCins } from './document-identity-binding.js';
import { coverNamesCompany, coverNameJudgeable } from './document-download-verifier.js';
import type { GuardIpo } from './document-other-ipo-guard.js';

export type SharedBytesVerdict =
  | { verdict: 'FOREIGN'; by: 'cin' | 'cover_name' | 'value_match' | 'uncertain_owner'; reason: string }
  | { verdict: 'UNDECIDED'; reason: string };

const normalizeCin = (cin: string | null | undefined): string | null => {
  const cleaned = (cin ?? '').replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9]{21}$/.test(cleaned) ? cleaned : null;
};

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

  if (!coverNameJudgeable(ipo.companyName ?? '') || !coverNameJudgeable(other.companyName ?? '')) {
    return { verdict: 'UNDECIDED', reason: 'no CIN printed and a company name folds to under 6 letters: a cover cannot be matched by it' };
  }
  const namesOther = coverNamesCompany(cover, other.companyName ?? '');
  const namesThis = coverNamesCompany(cover, ipo.companyName ?? '');
  if (namesOther && !namesThis) return { verdict: 'FOREIGN', by: 'cover_name', reason: `no CIN printed; the cover names ${other.companyName}, not ${ipo.companyName}` };
  return { verdict: 'UNDECIDED', reason: `no CIN printed; cover names ${namesOther ? 'both companies' : namesThis ? 'this company only' : 'neither company'}` };
}

// ---------------------------------------------------------------------------------------------------------
// OD-222: value evidence for a pair with no cover text (documents read before page text was stored, 10 Sep 2026).
// ---------------------------------------------------------------------------------------------------------

/** A value the shared document wrote onto IPO A: `id` is `<table>.<column>`. */
export interface EvidenceField { id: string; value: string }
export type ValueEvidenceVerdict = SharedBytesVerdict & { matched: string[]; ownHits: string[]; neutral: string[] };

/**
 * Only values that belong to ONE company are evidence. A registrar, lead managers, bankers, the exchange, a city or a
 * sector are shared by many IPOs, so a match on them proves nothing and could name the true owner foreign.
 */
const EVIDENCE_COLUMNS = new Set([
  'ipo_details.companyDescription', 'ipos.companyDescription', 'ipo_details.complianceOfficer', 'ipo_details.complianceOfficerEmail',
  'ipo_details.complianceOfficerPhone', 'ipo_details.companyAddress', 'ipo_details.companyPhone', 'ipo_details.companyEmail', 'ipos.objectives',
]);
const MIN_MATCHED = 2;
const WORD_COVERAGE = 0.85;
const MIN_WORDS_FOR_COVERAGE = 8;
/** A mailbox domain shared by everyone says nothing about whose document it is. */
const FREE_MAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'yahoo.in', 'hotmail.com', 'outlook.com', 'live.com', 'rediffmail.com', 'icloud.com', 'protonmail.com', 'aol.com']);
/** Words that name a place, an exchange or a legal form, never one company: a value made of these alone is not distinctive. */
const GENERIC_WORDS = new Set(['nse', 'bse', 'sme', 'emerge', 'platform', 'mainboard', 'main', 'board', 'stock', 'exchange', 'india', 'indian', 'limited', 'ltd', 'private', 'pvt', 'mumbai', 'delhi', 'pune', 'chennai', 'kolkata', 'bengaluru', 'bangalore', 'ahmedabad', 'hyderabad', 'maharashtra', 'gujarat', 'karnataka']);
const alnum = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const wordsOf = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== '');

type Needle = { kind: 'text' | 'email' | 'phone'; key: string; words: string[] };

/** Distinctive values only: text of 8+ characters, an email (by its domain) or a phone number. Never a date, time, number or JSON. */
function needleOf(raw: string): Needle | null {
  const v = raw.trim();
  if (v === '' || /^\d{4}-\d{2}-\d{2}/.test(v) || /^\d{1,2}:\d{2}/.test(v) || /^[[{]/.test(v)) return null;
  const email = /^[^@\s]+@([^@\s]+\.[^@\s]+)$/.exec(v);
  if (email) {
    const key = alnum(email[1]);
    return key.length >= 8 && !FREE_MAIL_DOMAINS.has(email[1].toLowerCase()) ? { kind: 'email', key, words: [] } : null;
  }
  const digits = v.replace(/\D/g, '');
  if (/^[+\d][\d\s()+-]*$/.test(v)) {
    return /[+\s()-]/.test(v) && digits.length >= 8 && digits.length <= 15 ? { kind: 'phone', key: digits, words: [] } : null;
  }
  const key = alnum(v);
  const own = wordsOf(v).filter((w) => !GENERIC_WORDS.has(w));
  return key.length >= 8 && /[a-z]{4}/.test(key) && own.join('').length >= 8 ? { kind: 'text', key, words: wordsOf(v) } : null;
}

/** Long text survives OCR dropping a letter: 85% of its distinct words inside ONE window of the text, never spread over a book. */
function coveredInWindow(words: string[], textWords: string[]): boolean {
  const need = [...new Set(words)];
  const size = Math.ceil(words.length * 1.5);
  const step = Math.max(1, Math.floor(size / 4));
  for (let at = 0; at < Math.max(1, textWords.length - size + step); at += step) {
    const win = new Set(textWords.slice(at, at + size));
    if (need.filter((w) => win.has(w)).length / need.length >= WORD_COVERAGE) return true;
  }
  return false;
}

/**
 * One fact stored in two columns counts once: needles of the same kind with the same key, or text needles where one key
 * contains the other, are one fact (connected components, so the count does not depend on order).
 */
const endsWithOther = (a: string, b: string): boolean => (a.length >= b.length ? a.endsWith(b) : b.endsWith(a));

function distinctFacts(needles: Needle[]): number {
  const parent = needles.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const same = (a: Needle, b: Needle): boolean =>
    a.kind === b.kind && (a.key === b.key || (a.kind === 'text' && (a.key.includes(b.key) || b.key.includes(a.key))) ||
      // one phone with and without its country or trunk prefix; one mailbox domain and a subdomain of it
      (a.kind === 'phone' && endsWithOther(a.key.replace(/^0+/, ''), b.key.replace(/^0+/, ''))) || (a.kind === 'email' && endsWithOther(a.key, b.key)));
  for (let i = 0; i < needles.length; i++) for (let j = i + 1; j < needles.length; j++) if (same(needles[i], needles[j])) parent[find(i)] = find(j);
  return new Set(needles.map((_, i) => find(i))).size;
}

class SearchText {
  readonly norm: string;
  /** The digits of each printed number (a run of digits with spaces, dots, dashes, brackets), never digits joined across words. */
  readonly numbers: string[];
  private words: string[] | null = null;
  /**
   * `strict` reads B's text: digit groups joined by exactly ONE separator (OD-222). A's own text keeps the loose read
   * (any run of separators), so the mixed-document check that protects the true owner is never weaker (E-fl-evidence-hardening).
   */
  constructor(readonly raw: string, strict = false) {
    this.norm = alnum(raw);
    const printed = strict ? /\+?\(?\d+(?:(?:\)[ \t-]?|[ \t-]\(?|\()\d+)*/g : /\+?\(?\d(?:[\d()\- \t]*\d)?/g;
    this.numbers = (raw.match(printed) ?? []).map((m) => m.replace(/\D/g, '')).filter((d) => d.length >= 8);
  }
  has(n: Needle): boolean {
    if (n.kind === 'phone') return this.numbers.some((d) => d.includes(n.key));
    if (this.norm.includes(n.key)) return true;
    if (n.kind === 'text' && n.words.length >= MIN_WORDS_FOR_COVERAGE) return coveredInWindow(n.words, (this.words ??= wordsOf(this.raw)));
    return false;
  }
}

/**
 * `fields` are what the shared document wrote onto this IPO (A). `otherText` is the stored page text of the other
 * holder's (B's) OTHER documents, `ownText` that of A's other documents; both exclude the shared bytes. FOREIGN only
 * when at least MIN_MATCHED distinctive values are printed in B's text and none is printed in A's own text. A value
 * in neither text is neutral. B's OCR receipts are never used: they are noisy, the page text is not a guess.
 */
export function decideByValueEvidence(args: { fields: EvidenceField[]; otherText: string; ownText: string }): ValueEvidenceVerdict {
  const empty = { matched: [] as string[], ownHits: [] as string[], neutral: [] as string[] };
  const own = new SearchText(args.ownText);
  if (args.otherText.trim() === '') {
    // Own hits are still read, so the uncertain-owner rule (OD-232) never blanks a mixed document.
    const ownOnly = args.fields.filter((f) => { const n = EVIDENCE_COLUMNS.has(f.id) ? needleOf(f.value) : null; return n !== null && own.has(n); }).map((f) => f.id);
    return { verdict: 'UNDECIDED', reason: "no page text stored for the other IPO's other documents: no value can be checked", ...empty, ownHits: ownOnly };
  }
  const other = new SearchText(args.otherText, true);
  const matched: string[] = [];
  const matchedNeedles: Needle[] = [];
  const ownHits: string[] = [];
  const neutral: string[] = [];
  let distinctive = 0;
  for (const f of args.fields) {
    const n = EVIDENCE_COLUMNS.has(f.id) ? needleOf(f.value) : null;
    if (!n) continue;
    distinctive++;
    const inOwn = own.has(n);
    if (inOwn) ownHits.push(f.id);
    if (other.has(n)) { matched.push(f.id); matchedNeedles.push(n); }
    else if (!inOwn) neutral.push(f.id);
  }
  const detail = { matched, ownHits, neutral };
  if (ownHits.length > 0) return { verdict: 'UNDECIDED', reason: `${ownHits.join(', ')} also printed in this IPO's own documents: a mixed document`, ...detail };
  const facts = distinctFacts(matchedNeedles);
  if (facts < MIN_MATCHED) return { verdict: 'UNDECIDED', reason: `${facts} distinct fact(s) (${matched.length} column(s)) of ${distinctive} distinctive values found in the other IPO's documents (needs ${MIN_MATCHED})`, ...detail };
  return { verdict: 'FOREIGN', by: 'value_match', reason: `${facts} distinct facts (${matched.join(', ')}) printed in the other IPO's own documents and in none of this IPO's`, ...detail };
}

/**
 * OD-232 (amends OD-208 / OD-222): the pair has no cover text on either copy and the value evidence left this copy
 * UNDECIDED. A reader must never be shown a value that may be another company's, so the values this copy's document
 * wrote are blanked (awaited) when this IPO's own other documents do not print any of them (`ownHits` empty) and the
 * document wrote at least one value here. A mixed document (any own hit) and a copy that wrote nothing stay UNDECIDED.
 */
export function decideUncertainOwner(args: { evidence: ValueEvidenceVerdict; writtenValues: number }): SharedBytesVerdict {
  const { evidence, writtenValues } = args;
  if (evidence.verdict === 'FOREIGN') return evidence;
  if (evidence.ownHits.length > 0) return evidence;
  if (writtenValues === 0) return { verdict: 'UNDECIDED', reason: `${evidence.reason}; this copy's document wrote no value here, nothing to blank` };
  return { verdict: 'FOREIGN', by: 'uncertain_owner', reason: `owner not provable (${evidence.reason}); ${writtenValues} value(s) from this document, none confirmed by this IPO's own documents: blank until a source confirms` };
}
