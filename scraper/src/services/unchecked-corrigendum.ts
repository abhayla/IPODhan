/**
 * Is there a correction notice (corrigendum or addendum) on file that may change the share figures of
 * the offer? A reader of the older filing asks here before it writes one.
 *
 * A notice that has not been read holds them. One that has been read (its page text is stored) holds
 * them only when it touches them (corrigendum-verdict.ts). A notice older than the offer document we
 * read corrects a draft of it and does not count.
 */
import { sql } from 'drizzle-orm';
import { readNotice, type CorrectionTopic } from './corrigendum-verdict.js';

export interface DocumentRef {
  type: string | null;
  url: string | null;
  title?: string | null;
}

export interface NoticeRow extends DocumentRef {
  id?: string;
  filing_date?: string | null;
  pages?: string[] | null;
  sha256?: string | null;
  /** The day the document was first stored: the latest a notice with no date of its own can be. */
  seen_date?: string | null;
  extraction_status?: string | null;
}

export interface NoticeDb {
  execute(query: ReturnType<typeof sql>): Promise<unknown>;
}

/** Price band advertisements were once stored as ADDENDUM; they correct nothing. */
const PRICE_BAND_NAME = /price[\s_%20-]*band/i;
const SHARE_TOPICS: readonly CorrectionTopic[] = ['offer_shares', 'market_maker', 'reservation_counts'];

/** Some corrigenda are filed under the RHP type (Apar's BSE zip), so the file name counts too. */
export function isCorrigendum(document: DocumentRef): boolean {
  if (document.type === 'CORRIGENDUM') return true;
  // A file inside a correction zip is judged by its own name: the zip can carry the whole RHP.
  const [zip, member] = (document.url ?? '').split('#member=');
  const fileName = member === undefined ? zip : (decodeURIComponent(member).split('/').pop() as string);
  if (/corrigend/i.test(fileName)) return true;
  return document.type === 'ADDENDUM' && !PRICE_BAND_NAME.test(`${document.url ?? ''} ${document.title ?? ''}`);
}

/** The filing date, else the date an exchange put in the file name ("Addendum_APPL_23012026_..."). */
export function noticeDate(row: NoticeRow): string | null {
  // The column is selected as text, so the date needs no time-zone conversion.
  if (row.filing_date) return String(row.filing_date).slice(0, 10);
  // "..._16122026.zip", "..._171220262003.zip" (date then time), "..._09.12.2026.pdf".
  const m = (row.url ?? '').match(/_(\d{2})\.?(\d{2})\.?(20\d{2})(?=\d{0,4}[_.#])/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

/** The notices that still say something about the filing we read, oldest first. */
/** Its own date, else the day it was first stored (the latest it can be). Orders and retires notices. */
export function effectiveDate(row: NoticeRow): string | null {
  return noticeDate(row) ?? row.seen_date?.slice(0, 10) ?? null;
}

export function countingNotices(documents: readonly NoticeRow[]): NoticeRow[] {
  const offerDates = documents
    .filter((d) => (d.type === 'RHP' || d.type === 'PROSPECTUS') && !isCorrigendum(d))
    .map(noticeDate)
    .filter((d): d is string => d !== null)
    .sort();
  const newestOffer = offerDates[offerDates.length - 1];
  const notices = documents.filter(isCorrigendum).filter((n) => {
    // A correction zip stored under the offer type: once the notice inside it has its own row, that row counts.
    if (n.type !== 'CORRIGENDUM' && n.type !== 'ADDENDUM' && n.url && !n.url.includes('#')) {
      if (documents.some((d) => d.url?.startsWith(`${n.url}#member=`) && isCorrigendum(d))) return false;
    }
    const date = effectiveDate(n);
    return !(newestOffer && date && date < newestOffer);
  });
  return notices.sort((a, b) => (effectiveDate(a) ?? '9999').localeCompare(effectiveDate(b) ?? '9999'));
}

export async function loadCountingNotices(
  db: NoticeDb,
  ipoId: string
): Promise<Array<NoticeRow & { id: string; pages: string[] }>> {
  const result = await db.execute(sql`
    SELECT d.id::text AS id, d.type::text AS type, d.url, d.title, d.filing_date::text AS filing_date,
           d.sha256, d.extraction_status::text AS extraction_status, d.created_at::date::text AS seen_date,
           (SELECT array_agg(p.text ORDER BY p.page_number) FROM document_pages p WHERE p.document_id = d.id) AS pages
      FROM documents d
     WHERE d.ipo_id = ${ipoId}::uuid AND d.is_active IS NOT FALSE`);
  const rows = (Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])) as NoticeRow[];
  // Only a notice's own text is judged. An offer document filed under a correction name holds figures
  // until the notice inside it is stored, but its text is never read as a correction.
  return countingNotices(rows).map((n) => ({
    ...n,
    id: n.id as string,
    pages: n.type === 'CORRIGENDUM' || n.type === 'ADDENDUM' ? (n.pages ?? []) : [],
  }));
}

export async function hasUncheckedCorrigendum(db: NoticeDb, ipoId: string): Promise<boolean> {
  const notices = await loadCountingNotices(db, ipoId);
  return notices.some((n) => {
    if (n.pages.length === 0) return true;
    const { topics } = readNotice(n.pages);
    return SHARE_TOPICS.some((t) => topics.has(t));
  });
}

/**
 * Notices the pending list misses: one read before its page text was kept, or one stored as an
 * ADDENDUM. A failed read is left to the normal retry gate.
 */
export async function loadUnreadNotices(
  db: NoticeDb,
  ipoId: string
): Promise<Array<{ id: string; type: string; sha256: string }>> {
  const notices = await loadCountingNotices(db, ipoId);
  return notices
    .filter(
      (n) =>
        n.pages.length === 0 &&
        n.sha256 &&
        (n.type === 'CORRIGENDUM' || n.type === 'ADDENDUM') &&
        n.extraction_status !== 'FAILED' &&
        n.extraction_status !== 'MANUAL_REVIEW'
    )
    .map((n) => ({ id: n.id, type: n.type as string, sha256: String(n.sha256).trim() }));
}

/** Any counting notice, whatever it touches: OD-316 takes no promoter holding from a document while one is on file. */
export async function hasCountingNotice(db: NoticeDb, ipoId: string): Promise<boolean> {
  return (await loadCountingNotices(db, ipoId)).length > 0;
}
