/**
 * Corporate Identification Number (MCA, India): 21 upper-case alphanumerics.
 * The same shape `ipos.cin` stores and `scraper/src/utils/validators.ts` accepts.
 * Whitespace is removed and case folded; anything else that is not 21
 * alphanumerics is not a CIN and is returned as null, never guessed.
 */
export function normalizeCin(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9]{21}$/.test(cleaned) ? cleaned : null;
}

/**
 * A CIN's listing letter (L/U), industry code and company class (PTC to PLC) change over a company's
 * life; state, incorporation year and registration number do not (requirement 3.1, OD-177 state 3).
 * Null for anything that is not a CIN.
 */
export function cinRegistration(value: string | null | undefined): string | null {
  const cin = normalizeCin(value);
  return cin ? cin.slice(6, 12) + cin.slice(15) : null;
}

/** THE comparison of two CINs: do they name one company? An unknown or malformed CIN proves nothing: false. */
export function sameCinCompany(a: string | null | undefined, b: string | null | undefined): boolean {
  const ra = cinRegistration(a);
  return ra !== null && ra === cinRegistration(b);
}
