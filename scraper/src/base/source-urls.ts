import type { ScraperSource } from '../services/types.js';

// D48: where each web/API source's values are fetched from. Used as the source URL on every write
// that source makes, next to the fetch time. These are COARSE (the source's API or site, not the page of one IPO);
// a scraper with a more exact endpoint overrides getSourceUrl().
const SOURCE_URLS: Partial<Record<ScraperSource, string>> = {
  NSE: 'https://www.nseindia.com/',
  BSE: 'https://api.bseindia.com/BseIndiaAPI/api/',
  CHITTORGARH: 'https://webnodejs.chittorgarh.com/cloud/report/data-read',
  MONEYCONTROL: 'https://www.moneycontrol.com/',
  API_FALLBACK: 'https://api.ipoalerts.in',
};

export function defaultSourceUrl(source: ScraperSource): string {
  return SOURCE_URLS[source] ?? '';
}
