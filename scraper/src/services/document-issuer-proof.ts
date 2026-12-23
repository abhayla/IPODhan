/**
 * Is a document PROVEN to be this IPO's? (row E-id-doc-no-cin-similar-name)
 *
 * The download gate used `coverNamesCompany`: every word of the stored name somewhere on page 1.
 * Page 1 prints other companies too (the stock exchanges, lead managers, registrar), and a company
 * whose name contains ours ("New X Limited", "X Infra Limited") carries all our words. On real
 * covers that passed almost every document for "National Stock Exchange of India Limited".
 *
 * Proven means, in order:
 *   1. the page prints the IPO's own CIN (same state + year + registration number, so an L/U or
 *      industry-code change does not refuse it); or
 *   2. the page prints this company's name WHOLE, as a company name of its own: the name's words
 *      together and in order, followed by "Limited"/"Ltd"/"Private"/"Pvt", and not preceded by
 *      another name word.
 *   3. the file is the NSE archive named for this IPO's own symbol (ANCHOR_<SYMBOL>.zip), which is
 *      what proves a scanned page whose text layer garbles the name.
 * Anything else is not proven. Exchanges, depositories and registrars are named on other issuers'
 * documents, so their own documents are proven by CIN only.
 */

import { readCins } from './document-identity-binding.js';

const FORM_WORDS = new Set(['limited', 'ltd', 'private', 'pvt']);

/** Words that may stand before an issuer's name in running text ("IPO of X Limited"). */
const LEAD_IN_WORDS = new Set([
  // "limited" ends the name before it
  'limited', 'ltd',
  // cover headings printed on the same line as the name
  'prospectus', 'announcement', 'at',
  'of', 'for', 'by', 'the', 'in', 'to', 'and', 'company', 'issuer', 'named', 'our', 'ipo', 'offer', 'issue', 'from', 'with', 'm/s',
]);

/** Institutions whose names other issuers' documents print. Matched on the folded core name. */
const CIN_ONLY_NAMES = new Set([
  'nationalstockexchangeofindia', 'nse', 'nseindia', 'bse', 'bombaystockexchange', 'metropolitanstockexchangeofindia',
  'nationalsecuritiesdepository', 'centraldepositoryservicesindia', 'kfintechnologies', 'mufgintimeindia', 'linkintimeindia',
  'bigshareservices', 'computeragemanagementservices',
]);

interface Token {
  word: string;
  /** The raw text between the previous token and this one. */
  gap: string;
}

function tokens(text: string): Token[] {
  const s = String(text ?? '').toLowerCase().replace(/&/g, ' and ');
  const out: Token[] = [];
  let last = 0;
  for (const m of s.matchAll(/[a-z0-9]+/g)) {
    out.push({ word: m[0], gap: s.slice(last, m.index) });
    last = (m.index ?? 0) + m[0].length;
  }
  return out;
}

/** The stored name's words, without a leading "the" and without the trailing corporate form. */
function coreWords(companyName: string): string[] {
  const words = tokens(companyName).map((t) => t.word);
  if (words[0] === 'the') words.shift();
  while (words.length > 0 && (FORM_WORDS.has(words[words.length - 1]) || words[words.length - 1] === 'ipo')) words.pop();
  return words;
}

/** "Holdings" on the file, "Holding" on the cover: a plural "s" is the only spelling slack. */
const sameWord = (a: string, b: string) => a === b || (a.length >= 5 && b.length >= 5 && (a === `${b}s` || b === `${a}s`));

/** True when the token at `i` does not continue a longer name to its left. */
function startsAName(all: Token[], i: number): boolean {
  if (i === 0) return true;
  // A line break, bracket, quote or list punctuation ends what came before. A hyphen, a dot or
  // plain spaces do not ("Indo-Asian", "A. B. Traders").
  if (/[\n\r()[\]{}"'“”‘’:;,|/<>•*]/.test(all[i].gap)) return true;
  return LEAD_IN_WORDS.has(all[i - 1].word);
}

export function namesIssuerWhole(pageText: string, companyName: string): boolean {
  const wanted = coreWords(companyName);
  if (wanted.length === 0 || CIN_ONLY_NAMES.has(wanted.join(''))) return false;
  const all = tokens(pageText);
  for (let i = 0; i + wanted.length < all.length; i++) {
    let at = i;
    if (!wanted.every((w) => sameWord(all[at++]?.word ?? '', w))) continue;
    if (!FORM_WORDS.has(all[at]?.word ?? '')) continue;
    if (startsAName(all, i)) return true;
  }
  return false;
}

/** The part of a CIN that stays through a listing, industry-code or company-class change. */
const cinRegistration = (cin: string) => cin.slice(6, 12) + cin.slice(15);

export type IssuerProof = 'cin' | 'name' | 'symbol' | null;

/** NSE names each issue archive `<KIND>_<SYMBOL>.zip` (a zip member adds `#member=`). */
function isNseArchiveOfSymbol(url: string, symbol: string): boolean {
  const m = String(url).match(/^https:\/\/nsearchives\.nseindia\.com\/content\/ipo\/[A-Z]+_([^/?#]+)\.(?:zip|pdf)(?:#|$)/i);
  return m !== null && symbol.trim() !== '' && m[1].toUpperCase() === symbol.trim().toUpperCase();
}

export function proveIssuer(
  pageText: string,
  ipo: { companyName: string; cin?: string | null; symbol?: string | null; url?: string }
): IssuerProof {
  const stored = String(ipo.cin ?? '').replace(/\s+/g, '').toUpperCase();
  if (stored.length === 21 && readCins(pageText).some((c) => cinRegistration(c) === cinRegistration(stored))) return 'cin';
  if (namesIssuerWhole(pageText, ipo.companyName)) return 'name';
  return isNseArchiveOfSymbol(ipo.url ?? '', ipo.symbol ?? '') ? 'symbol' : null;
}
