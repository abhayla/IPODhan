// Which website the scraper checks an IPO against is internal. These `ipos` columns stay readable
// to the admin tools and the scraper, and are never part of a public read.
export const INTERNAL_IPO_COLUMNS = ['verifierUrl', 'historicalDataSource'] as const;

export type InternalIpoColumn = (typeof INTERNAL_IPO_COLUMNS)[number];
