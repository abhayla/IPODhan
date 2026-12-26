/**
 * Registrar name -> registrars.id resolver (P3-2, T-278).
 *
 * `ipos.registrar` is free text; `ipos.registrar_id` is the FK to the
 * `registrars` reference table. This is the pure matching core: exact
 * normalized-name matching only (strip legal suffix, case, punctuation), plus
 * a small alias table for known corporate renames a normalizer cannot bridge
 * (e.g. Link Intime India Pvt Ltd rebranded to MUFG Intime India Pvt Ltd —
 * different words, same registrar). An unmatched name returns null and is
 * NEVER guessed at with a fuzzy/partial match — a wrong registrar_id would
 * point a user's allotment check at someone else's registrar.
 */

export interface RegistrarLookupRow {
  id: string;
  name: string;
  shortName: string | null;
}

/**
 * Known aliases a legal-suffix normalizer cannot bridge. A name is matched as written AND as its alias, so a rename
 * resolves whichever of the two names the reference row carries.
 */
const REGISTRAR_ALIASES: Record<string, string> = {
  // Link Intime India Private Limited became MUFG Intime India Private Limited on 31 December 2024 (NSE/BSE filings).
  'link intime india': 'mufg intime india',
  'mufg intime india': 'link intime india',
  'link intime': 'mufg intime',
  'mufg intime': 'link intime',
  // Typo seen in prod scrape data, explicit for the same reason as the one below.
  'maashitla securitries': 'maashitla securities',
  // Single-letter-drop typo ("Servies" for "Services") seen in prod scrape data —
  // an explicit alias, not fuzzy matching, so it never risks a wrong guess (T-278F).
  'bigshare servies': 'bigshare services',
};

/**
 * A legal suffix cut off mid-word by a source's width limit: "MUFG Intime India Private Limi" (30 characters, prod
 * 2026-12-18, crystal-crop-protection-ltd) never matched, so its registrar_id stayed NULL for good. Only a partial
 * of the LEGAL FORM is repaired (at least "private l" or "pvt l"): the words before it must still equal a reference
 * name exactly, so a name cut inside the company words stays unmatched and is never guessed at.
 */
const PARTIAL_LEGAL_SUFFIX = /\s+(?:private\s+l(?:i(?:m(?:i(?:t(?:e)?)?)?)?)?|pvt\.?\s+l(?:t)?)$/i;

function normalizeRegistrarName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    // "M/s" and "Messrs" are forms of address, not part of the firm's name.
    .replace(/^(?:m\s*\/\s*s\b\.?|messrs\b\.?)\s*/, '')
    // Drop an address/contact block riding on the same string, delimited by '^'
    // (a known scrape-pollution artifact — see scraper's sanitizeRegistrar) —
    // MUST run before the parenthetical strip so an address containing '(' text
    // doesn't confuse it (T-278F).
    .replace(/\^.*$/, '')
    .trim()
    // Drop a parenthetical rename note ("(formerly known as ...)").
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    // Drop curly/straight quotes some sources wrap the old name in.
    .replace(/["“”]/g, '')
    .replace(/\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // Re-insert a space where a legal suffix got glued to the preceding word
    // with no separating whitespace ("TechnologiesLimited") — a scrape
    // artifact seen in prod (T-278F), otherwise the trailing-suffix strip
    // below (anchored on `\s+`) never fires.
    .replace(/([a-z])(limited|ltd|private)\b/gi, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(PARTIAL_LEGAL_SUFFIX, '')
    .trim()
    .replace(/\s+(private\s+limited|pvt\.?\s+limited|pvt\.?\s+ltd\.?|private\s+ltd\.?|pvt\.?|limited|ltd\.?)$/i, '')
    .trim();
}

/** Whitespace-stripped fallback key, so "Big Share" and "Bigshare" converge —
 *  mirrors `compactCompanyNameKey`'s established word-break-fold precedent
 *  for company names (company-name-normalizer.ts). */
function compactKey(name: string): string {
  return normalizeRegistrarName(name).replace(/\s+/g, '');
}

/**
 * Resolve a free-text registrar name to a `registrars.id`, or null if it does
 * not match exactly one reference row. `registrars` is normally the full
 * result of `RegistrarRepository.findAll()` (15 rows, 7-day cached — cheap to
 * pass on every call).
 */
export function resolveRegistrarId(
  registrarName: string | null | undefined,
  registrars: RegistrarLookupRow[]
): string | null {
  if (!registrarName) return null;

  const normalizedInput = normalizeRegistrarName(registrarName);
  if (!normalizedInput) return null;

  const alias = REGISTRAR_ALIASES[normalizedInput];
  const inputs = alias ? [normalizedInput, alias] : [normalizedInput];
  const compactInputs = inputs.map((n) => n.replace(/\s+/g, ''));

  let matches = registrars.filter((r) => {
    const normalizedName = normalizeRegistrarName(r.name);
    const normalizedShort = r.shortName ? normalizeRegistrarName(r.shortName) : null;
    return inputs.includes(normalizedName) || (normalizedShort !== null && inputs.includes(normalizedShort));
  });

  // Fallback tier: fold remaining whitespace differences ("Big Share" vs
  // "Bigshare") — only reached when the exact-normalized tier found nothing.
  if (matches.length === 0) {
    matches = registrars.filter((r) => {
      const compactName = compactKey(r.name);
      const compactShort = r.shortName ? compactKey(r.shortName) : null;
      return compactInputs.includes(compactName) || (compactShort !== null && compactInputs.includes(compactShort));
    });
  }

  // Ambiguous (0 or 2+) matches are never guessed at — only an unambiguous
  // exact match populates the FK.
  return matches.length === 1 ? matches[0].id : null;
}

const sameRegistrarText = (name: unknown): string => String(name ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * What a write of `ipos.registrar` must do to `ipos.registrar_id`, which the page's registrar card reads:
 * `undefined` leaves it (the name does not change); otherwise the firm the new name resolves to, or null so the card
 * shows the name alone and never the previous registrar.
 */
export function registrarIdForNameChange(
  storedName: unknown,
  newName: unknown,
  registrars: RegistrarLookupRow[]
): string | null | undefined {
  if (sameRegistrarText(storedName) === sameRegistrarText(newName)) return undefined;
  return resolveRegistrarId(typeof newName === 'string' ? newName : null, registrars);
}

/** One registrar under two spellings ("MUFG Intime India Pvt. Ltd." / "MUFG Intime Private Limited"). A rename is NOT
 *  the same spelling: a filing under the old name prints the old contact. */
export function sameRegistrarFirm(a: string | null | undefined, b: string | null | undefined): boolean {
  const key = (n: string | null | undefined) => compactKey(n ?? '').replace(/india$/, '');
  return key(a) !== '' && key(a) === key(b);
}

const CONTACT_COLUMNS = ['sebiRegNo', 'contactPerson', 'phone', 'email', 'grievanceEmail'] as const;

interface RegistrarRowLike {
  role: string;
  name: string;
  sebiRegNo: string | null;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  grievanceEmail: string | null;
}

/** `row` with every contact column it lacks taken from `other`, when both are the same registrar's row. */
export function withRegistrarContact<T extends RegistrarRowLike>(row: T, other: RegistrarRowLike | undefined): T {
  if (!other || row.role !== 'REGISTRAR' || other.role !== 'REGISTRAR' || !sameRegistrarFirm(row.name, other.name)) return row;
  const out = { ...row };
  for (const c of CONTACT_COLUMNS) out[c] = row[c] ?? other[c];
  return out;
}
