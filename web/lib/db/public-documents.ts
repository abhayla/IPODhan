import { isThirdPartySiteUrl, THIRD_PARTY_SITE_NAMES } from '@ipodhan/shared/utils/third-party-hosts';

// The names of the third-party IPO sites we read never appear to a reader: not as a link host and
// not as a "(Site)" suffix an older writer put on a document title.
const SITE_SUFFIX = new RegExp(`\\s*\\((${THIRD_PARTY_SITE_NAMES})[^)]*\\)\\s*$`, 'i');

export function publicDocumentTitle(title: string): string {
  return typeof title === 'string' ? title.replace(SITE_SUFFIX, '') : title;
}

/** Drops documents hosted on a third-party IPO site and strips the site's name from the rest. */
export function publicDocuments<T extends { url: string; title: string }>(rows: T[]): T[] {
  return rows
    .filter((row) => !isThirdPartySiteUrl(row.url))
    .map((row) => ({ ...row, title: publicDocumentTitle(row.title) }));
}
