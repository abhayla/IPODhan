// Which website the scraper checks an IPO against is internal. These `ipos` columns stay readable
// to the admin tools and the scraper, and are never part of a public read.
// `ratingRationale` is stored advice wording ("Below average rating ..."), never public (OD-280).
export const INTERNAL_IPO_COLUMNS = ['verifierUrl', 'historicalDataSource', 'ratingRationale'] as const;

export type InternalIpoColumn = (typeof INTERNAL_IPO_COLUMNS)[number];
