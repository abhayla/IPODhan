/**
 * The identity fold for matching a name on Chittorgarh's IPO list (report 82) to a stored company name.
 *
 * The list prints a brand alias in a trailing bracket ("Encompass Design India (ScaleSauce)",
 * "OnEMI Technology Solutions (Kissht)") that the stored legal name never carries, so the shared
 * `foldCompanyIdentity` gives two different keys and the row is never matched (OD-182, A2, A10).
 * This wrapper drops ONE trailing bracket group before the shared fold, on both sides. A bracket in
 * the middle of a name stays, and a name that is only a bracket is folded as it is. A match still
 * needs the open date too (page-link plan), so a looser name alone never links or fills a row.
 */
import { foldCompanyIdentity } from '@ipodhan/shared/utils/company-identity-fold';

const TRAILING_BRACKET = /\s*\([^()]*\)\s*$/;
// The list leaves out "Ltd", the stored name keeps it. Taking it off first makes "last bracket" mean the same on both
// sides, so a bracket that is part of the legal name ("Amir Chand Jagdish Kumar (Exports) Ltd.") is dropped on both or neither.
const TRAILING_FORM = /(?:\s+|^)(?:private\s+|pvt\.?\s+)?(?:limited|ltd\.?)\s*$/i;

export function foldListIdentity(name: string | null | undefined): string {
  const raw = String(name ?? '');
  const stripped = foldCompanyIdentity(raw.replace(TRAILING_FORM, '').replace(TRAILING_BRACKET, ''));
  return stripped || foldCompanyIdentity(raw);
}
