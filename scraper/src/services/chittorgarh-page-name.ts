import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';

/**
 * Is the page headed with this company's name? Spacing is not part of a name's identity here ("Eco Fuel Systems" and
 * "Ecofuel Systems" are one issuer); the page-link judge still decides whether the page is this IPO's.
 */
export function isSameCompanyPageName(pageName: string | null | undefined, companyName: string): boolean {
  const fold = (n: string) => normalizeCompanyNameForMatching(n).replace(/\s+/g, '');
  return !!pageName && fold(pageName) === fold(companyName);
}
