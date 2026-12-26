/**
 * Is there a corrigendum on file for this IPO that nobody has checked against the offer document?
 * A corrigendum can revise any figure the offer document prints (Apar Advertisers, 16 Dec 2026: issue
 * size and category share counts), so a reader of the older filing asks here before it writes one.
 *
 * Nothing records yet that a corrigendum was checked, so every one on file counts as unchecked. When
 * such a record exists, exclude the checked documents here and every caller follows.
 */
import { sql } from 'drizzle-orm';

export interface DocumentRef {
  type: string | null;
  url: string | null;
  title?: string | null;
}

/** Price band advertisements were once stored as ADDENDUM; they correct nothing. */
const PRICE_BAND_NAME = /price[\s_%20-]*band/i;

/** Some corrigenda are filed under the RHP type (Apar's BSE zip), so the file name counts too. */
export function isCorrigendum(document: DocumentRef): boolean {
  if (document.type === 'CORRIGENDUM' || /corrigend/i.test(document.url ?? '')) return true;
  return document.type === 'ADDENDUM' && !PRICE_BAND_NAME.test(`${document.url ?? ''} ${document.title ?? ''}`);
}

export async function hasUncheckedCorrigendum(
  db: { execute(query: ReturnType<typeof sql>): Promise<unknown> },
  ipoId: string
): Promise<boolean> {
  const result = await db.execute(sql`
    SELECT d.type::text AS type, d.url, d.title FROM documents d
     WHERE d.ipo_id = ${ipoId}::uuid AND d.is_active IS NOT FALSE`);
  const rows = (Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])) as DocumentRef[];
  return rows.some(isCorrigendum);
}

/**
 * What a correction notice can put in doubt. A filing keeps giving every family the notice does not
 * name; nothing is ever taken from the notice itself (D128).
 */
export const NOTICE_FAMILIES = ['shareCounts', 'preIssueShares', 'discount', 'split', 'holding', 'sellers'] as const;
export type NoticeFamily = (typeof NOTICE_FAMILIES)[number];

/** Shares already outstanding before the offer are not something a notice on the offer plausibly revises. */
const HELD_WHEN_UNREAD: ReadonlySet<NoticeFamily> = new Set(NOTICE_FAMILIES.filter((f) => f !== 'preIssueShares'));

/**
 * Generous on purpose: a family named by mistake only leaves a blank, one missed lets a superseded
 * figure through. Matched on letters and digits alone, because a scan splits words ("Pro moters").
 */
const FAMILY_WORDS: Readonly<Record<NoticeFamily, RegExp>> = {
  shareCounts:
    /\d{5,}(equity)?shares|marketmaker|reservation|portion|netissue|netoffer|totalissue|totaloffer|freshissue|freshoffer|offerforsale|issuesize|offersize|qib|qualifiedinstitutional|noninstitutional|nii|individual|retail|postissue|postoffer|numberofequityshares|aggregatingupto/,
  preIssueShares: /preissue|preoffer|paidup|outstanding/,
  discount: /discount|eligibleemployee/,
  split: /qib|qualifiedinstitutional|noninstitutional|nii|individual|retail|allocation|reservation/,
  holding: /promoter|shareholding/,
  sellers: /sellingshareholder|offerforsale/,
};

/** A page shorter than this cannot be a notice that was read. */
const MIN_NOTICE_LETTERS = 200;

export function familiesNamedBy(pageTexts: ReadonlyArray<string>): ReadonlySet<NoticeFamily> {
  const text = pageTexts
    .join(' ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    // The notice's own list of what it corrects names the "Pre Issue Advertisement"; that is no figure.
    .replace(/pre(issue|offer)(and\w{0,20}?)?advertisement/g, '');
  const read =
    pageTexts.length > 0 &&
    pageTexts.every((t) => t.trim().length > 0) &&
    text.length >= MIN_NOTICE_LETTERS &&
    /corrigend|addendum/.test(text);
  if (!read) return HELD_WHEN_UNREAD;
  return new Set(NOTICE_FAMILIES.filter((family) => FAMILY_WORDS[family].test(text)));
}

interface NoticeRow extends DocumentRef {
  id: string;
  page_text: string | null;
}

/** The families every correction notice on file for this IPO puts in doubt; empty when none is on file. */
export async function heldByCorrigendum(
  db: { execute(query: ReturnType<typeof sql>): Promise<unknown> },
  ipoId: string
): Promise<ReadonlySet<NoticeFamily>> {
  const result = await db.execute(sql`
    SELECT d.id::text AS id, d.type::text AS type, d.url, d.title, p.text AS page_text
      FROM documents d LEFT JOIN document_pages p ON p.document_id = d.id
     WHERE d.ipo_id = ${ipoId}::uuid AND d.is_active IS NOT FALSE
     ORDER BY d.id, p.page_number`);
  const rows = (Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])) as NoticeRow[];
  const notices = new Map<string, string[]>();
  for (const row of rows.filter(isCorrigendum)) {
    // A notice filed under another type (a zip that holds the offer document) has that document's pages.
    const own = row.type === 'CORRIGENDUM' || row.type === 'ADDENDUM';
    const pages = notices.get(row.id) ?? [];
    pages.push(own ? (row.page_text ?? '') : '');
    notices.set(row.id, pages);
  }
  return new Set([...notices.values()].flatMap((pages) => [...familiesNamedBy(pages)]));
}
