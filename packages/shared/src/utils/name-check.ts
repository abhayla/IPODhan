/**
 * The one name check for every name field (lead managers, registrar, market maker, officers, promoters,
 * anchors), from every source and for every IPO type (write-path-spec "One name check", ruling W6, D18).
 * It judges only what a name can look like, never a list of IPOs or companies. An odd form passes
 * ("360 ONE WAM", initials, the one-word "Bigshare"); nothing is repaired or guessed here. An entry that
 * cannot be a name fails the whole list it came in, so a partial list is never shown as complete.
 */

// An address needs a dotted domain: "Mohan Lal @ Mohan" is an alias, not an e-mail.
const EMAIL_OR_WEB = /[^\s@]+@[^\s@]+\.[^\s@]+|\bwww\.|https?:\/\//i;
const BARE_DOMAIN = /^[\w-]+(?:\.[\w-]+)*\.(?:com|in|net|org|info|biz)\/?$/i;
/**
 * Ten or more digits standing on their own, however they are spaced: a telephone number. Shorter runs sit in real
 * names ("2726247 Ontario Inc."), and digits glued to letters are fund codes ("A/C ULGF00117/04/06...").
 */
const LONG_NUMBER = /(?<![\p{L}\d/])\d(?:[\s().+-]*\d){9,}(?![\p{L}\d])/u;
/**
 * A telephone, fax or mobile label followed by a number, anywhere in the value ("Tel: 2262 1234"): the label shows
 * a short run is a phone number. Six digits or more, so "Mobile 2000 Ventures" stays a name. A one-letter label
 * ("T:", "M:", "F:") counts only at the start of a part.
 */
const LABELLED_NUMBER =
  /(?:(?<![\p{L}\p{N}])(?:tele?(?:phones?|fax)?|ph(?:ones?)?|mob(?:ile)?|land[\s-]?line|cell|fax|toll[\s-]*free|contact(?=\s*(?:no\b|number\b|:)))(?:\s*[/&]\s*(?:tele?|fax|mob(?:ile)?))?\.?(?:\s*(?:no|number)s?\b)?(?:\s*\((?:o|r|off|office|res)\.?\))?|(?:^|[,;|])\s*[tmf]\s*(?=:))[\s.:#-]*\(?\s*\+?\s*\d(?:[\s().+/-]*\d){5,}/iu;
/** An e-mail label and its colon, however the address after it is written ("Email: ipo[at]example[dot]com"). */
const LABELLED_EMAIL = /(?<![\p{L}\p{N}])e[\s-]?mail(?:\s*(?:id|address))?(?:\s*:|\s+-\s)\s*\S/iu;
/** The whole value is one code ("INM000012345"). */
const LONE_CODE = /^\S*\d{7,}\S*$/;
const JOINING_WORDS = new Set('a an and at by for in of on or the to with'.split(' '));
const PLACEHOLDER = /^(?:n\.?\s*[/.]?\s*a\.?|nil|none|not (?:applicable|available|appointed)|tb[ad]|to be (?:announced|appointed|decided)|awaited)$/i;
/** A column heading or label read as a value. */
const LABEL_ONLY =
  /^(?:e-?mail(?: id)?|tel(?:ephone)?|phone|mobile|fax|website|contact(?: person| details)?|address|name|registrar(?: to the (?:issue|offer))?|(?:book running )?lead managers?|brlms?|market makers?|company secretary|compliance officer|sebi registration(?: (?:no|number))?)\s*[:.-]*$/i;
const GENERIC_FIRM_WORDS = new Set(
  'advisor advisors advisory private pvt limited ltd llp service services capital financial finance securities management markets market company co the and'.split(' ')
);

const words = (name: string): string[] => name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** A name made only of generic words is the tail of a wrapped or cut name ("Advisors Private Limited"), never a firm. */
export function isFirmNameFragment(name: string): boolean {
  return words(name.replace(/\([^)]*\)/g, ' ')).every((w) => GENERIC_FIRM_WORDS.has(w));
}

/** Why `value` cannot be a name, or null when it can. */
export function notANameReason(value: unknown): string | null {
  if (typeof value !== 'string') return 'not text';
  const name = value.trim();
  if (!name) return 'blank';
  // Documents print en, em and non-breaking dashes inside numbers; the number tests read them as hyphens.
  const dashed = name.replace(/[\u2010-\u2015\u2212]/g, '-');
  if (EMAIL_OR_WEB.test(name) || BARE_DOMAIN.test(name) || LABELLED_EMAIL.test(dashed)) return 'email or web address';
  if (LONG_NUMBER.test(dashed) || LABELLED_NUMBER.test(dashed) || LONE_CODE.test(dashed)) return 'phone or registration number';
  if ((name.match(/\p{L}/gu)?.length ?? 0) < 2) return 'no letters';
  if (PLACEHOLDER.test(name)) return 'placeholder';
  if (LABEL_ONLY.test(name)) return 'label';
  if (words(name).every((w) => JOINING_WORDS.has(w))) return 'joining word';
  if (isFirmNameFragment(name)) return 'only generic company words';
  return null;
}

export const cannotBeName = (value: unknown): boolean => notANameReason(value) !== null;

/** A single stored name, trimmed, or null when it cannot be a name. */
export function nameOrNull(value: unknown): string | null {
  return cannotBeName(value) ? null : (value as string).trim();
}

/**
 * A whole list of names, or null when any entry cannot be a name. Blank entries are not entries.
 * Callers keep their stored list on null: a failed read never blanks a value (D15).
 */
export function nameListOrNull(values: readonly unknown[] | null | undefined): string[] | null {
  const entries = (values ?? []).filter((v) => !(typeof v === 'string' && !v.trim()));
  if (entries.length === 0 || entries.some(cannotBeName)) return null;
  return [...new Set(entries.map((v) => (v as string).trim()))];
}

/** The columns that hold a person's or firm's name, as `table.fieldName`. */
const NAME_FIELDS = new Set([
  'ipos.registrar',
  'ipos.leadManagers',
  'ipo_details.complianceOfficer',
  'ipo_details.marketMakerName',
]);

/** Why a fetched answer for a name column cannot be saved; null for other columns and for good values. */
// The field plan names a column ("lead_managers"); the write path names a property ("leadManagers").
export function nameFieldRefusal(table: string, field: string, value: unknown): string | null {
  const property = field.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
  if (!NAME_FIELDS.has(`${table}.${property}`) || value === null || value === undefined) return null;
  const entries = Array.isArray(value) ? value : [value];
  for (const entry of entries) {
    const why = notANameReason(entry);
    if (why && why !== 'blank') return `not a name (${why}): ${JSON.stringify(entry)}`;
  }
  return null;
}
