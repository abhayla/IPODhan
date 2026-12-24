/**
 * D94 / OD-296: the mark of a value the checked Chittorgarh fill wrote (`field_sources.data_lineage`).
 * The mark carries the value, so a later writer that changes the column ends the fill's claim on it.
 */
export const CHITTORGARH_FILL_METHOD = 'CHITTORGARH_VALUE_FILL';

/** The anchor figures the fill marks. The investor count is left out: the fill never has one. */
export const anchorFingerprint = (r: { bidDate: string; totalSharesOffered: number; totalAmountRaised: string | number }): string =>
  `${r.bidDate}|${r.totalSharesOffered}|${Number(r.totalAmountRaised).toFixed(2)}`;

/** True while the stored figures are the second site's: the fill's mark matches and no exchange list came since. */
export const isSecondSiteAnchor = (
  row: Parameters<typeof anchorFingerprint>[0] & { investorList?: readonly unknown[] | null },
  mark: string | null | undefined
): boolean => !row.investorList?.length && mark === anchorFingerprint(row);
