/**
 * NSE quote page for an IPO, or null. Only the stored exchange symbol of an NSE-listed IPO is proof enough
 * to link: a page slug is not a symbol, and there is no BSE link because no proven BSE URL exists.
 */
export function nseQuoteUrl(
  symbol: string | null | undefined,
  listingExchanges: readonly string[] | null | undefined
): string | null {
  const ticker = symbol?.trim();
  if (!ticker || !listingExchanges?.includes('NSE')) return null;
  return `https://www.nseindia.com/get-quotes/equity?symbol=${encodeURIComponent(ticker.toUpperCase())}`;
}
