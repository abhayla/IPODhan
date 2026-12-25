/**
 * The firm names inside one stored or newly read syndicate member entry. The broker list in a price
 * band advertisement shares its lines with the signature block and body text of the next column, so an
 * entry can carry a date, a job title or a sentence, or several firms with no separator between them.
 * Only a piece shaped like a firm name is returned; nothing is repaired or guessed. One rule for the
 * scraper write door and the public page.
 */

/** A firm ends here; "(" after it continues the same name. "Itd"/"Lid" are how OCR reads "Ltd". */
const BOUNDARY = /(?<=\b(?:Limited|Ltd|Itd|Lid|LLP))(?:[.,;:]+\s*|\s+)(?:and\s+)?(?=[A-Z0-9])|;/i;
const FIRM_END = /\b(?:Limited|Ltd|Itd|Lid|LLP|Securities|Broking|Brokers|Consultancy|Wealth)$/i;
const NOT_A_FIRM = [
  /\b(?:date|place|on behal[ft]|board of|directors?|secretary|compliance|officer|chairman)\b/i,
  /\b(?:for|the|shall|tel|telephone|application|scsbs?|bank|sponsor|escrow|refund|syndicate|rhp|www)\b/i,
  /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s*\d/i,
  /\d{4,}|[@!|{}]/,
  /[a-z][A-Z][a-z]+[A-Z]/, // two or more words run together by OCR
];

export function syndicateMemberNames(raw: string): string[] {
  const text = raw
    // A printed telephone number ends one firm; the next one follows it.
    .replace(/\bTel(?:ephone)?\b\.?\s*:?\s*\+?[\d\s-]{5,}(?:and\b)?/gi, ';')
    .replace(/\((?:[^();]*\b(?:formerly|fomery|knownas|known as)\b[^();]*|[\s;]*)(?:\)|(?=;)|$)/gi, ' ')
    .replace(/\bSd\s*\/?-/g, ' ')
    .replace(/(?<=[a-z]{2})(?=Limited\b)/g, ' ') // "ServicesLimited", "PrivateLimited"
    .replace(/\bl(?=IFL\b)/g, 'I') // OCR reads the capital I of IIFL as l
    .replace(/[[\]]/g, '')
    .replace(/\s+/g, ' ');
  const names = text
    .split(BOUNDARY)
    .map((piece) => piece.trim().replace(/[\s.,;:]+$/, ''))
    .filter((name) => name.length >= 8 && name.length <= 90 && /^[A-Z0-9]/.test(name))
    .filter((name) => FIRM_END.test(name) && !NOT_A_FIRM.some((rx) => rx.test(name)));
  return [...new Set(names)];
}
