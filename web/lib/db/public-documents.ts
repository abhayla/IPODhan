// The names of the third-party IPO sites we read never appear to a reader: not as a link host and
// not as a "(Site)" suffix an older writer put on a document title.
const SITE = 'chittorgarh|moneycontrol|investorgain|ipowatch';
const SITE_HOST = new RegExp(`(^|\\.)(${SITE})\\.[a-z.]+$`, 'i');
const SITE_SUFFIX = new RegExp(`\\s*\\((${SITE})[^)]*\\)\\s*$`, 'i');

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

export function publicDocumentTitle(title: string): string {
  return typeof title === 'string' ? title.replace(SITE_SUFFIX, '') : title;
}

/** Drops documents hosted on a third-party IPO site and strips the site's name from the rest. */
export function publicDocuments<T extends { url: string; title: string }>(rows: T[]): T[] {
  return rows
    .filter((row) => !SITE_HOST.test(hostOf(row.url)))
    .map((row) => ({ ...row, title: publicDocumentTitle(row.title) }));
}
