import { isRealIPO } from '@ipodhan/shared/utils/offering-type';

/**
 * The reader address of a row's own page, or null when the row has none: `/ipos/[slug]` answers 404 for
 * every offering type that is not an IPO (OD-140). A list must not link such a row (requirement 10.15).
 */
export function ipoPageHref(slug: string, offeringType: string | null | undefined): string | null {
  return isRealIPO(offeringType) ? `/ipos/${slug}` : null;
}
