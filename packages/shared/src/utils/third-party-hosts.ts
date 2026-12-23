/**
 * The third-party IPO sites we read. A file hosted on one of them is not an offer document we hold:
 * a reader is never shown it, so document discovery must still look for the official copy
 * (BSE, NSE, SEBI, the company or its registrar). One home for web and scraper.
 */
export const THIRD_PARTY_SITE_NAMES = 'chittorgarh|moneycontrol|investorgain|ipowatch';

/**
 * A URL hosted on one of those sites, in a form both JavaScript and PostgreSQL (`!~*`) read the same
 * way. `[.]` instead of an escaped dot so it survives being written into a SQL string.
 */
export const THIRD_PARTY_URL_PATTERN = `^[a-z]+://([^/?#]*[.@])?(${THIRD_PARTY_SITE_NAMES})[.][a-z.]+(:[0-9]+)?([/?#]|$)`;

const THIRD_PARTY_URL = new RegExp(THIRD_PARTY_URL_PATTERN, 'i');

export function isThirdPartySiteUrl(url: string): boolean {
  return THIRD_PARTY_URL.test(url);
}
