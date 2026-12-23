// The one page judge every fill path uses (OD-252): a page just read is used only when the same list check and the
// same page score that build the unsafe set both allow the row's link. A score alone cannot see a page two rows
// hold, or a relaunch linked to the earlier offering's page.
import { fetchReport82, REPORT82_MIN_ROWS } from './chittorgarh-issue-type-job.js';
import { loadPageLinkRows, reportPagesOf } from './chittorgarh-page-link.js';
import type { ReportPage } from './chittorgarh-page-link-plan.js';
import { planLinkedPageChecks } from './linked-page-check.js';
import { pageIdOfLink, windowAgreement, windowsContradict, type StoredRow } from './chittorgarh-page-link-plan.js';
import { foldListIdentity } from './list-name-fold.js';
import { judgeFetchedPage, scorePageOf, sharesADate } from './page-link-judge.js';
import { loadPageVerdicts, type IdentityDb } from './identity-db.js';
import logger from '../utils/logger.js';

const LIST_TTL_MS = 30 * 60 * 1000;
let cached: { at: number; pages: ReportPage[] } | undefined;

/** The list read, kept for half an hour. A failed or short read throws: a link that cannot be checked writes nothing. */
export async function readListPages(): Promise<readonly ReportPage[]> {
  if (cached && Date.now() - cached.at < LIST_TTL_MS) return cached.pages; // app-clock-ok: cache age in this process
  const records = await fetchReport82({ requireAllYears: true });
  if (records.length < REPORT82_MIN_ROWS) throw new Error(`Chittorgarh report 82 returned ${records.length} rows, below the floor of ${REPORT82_MIN_ROWS}: page links not checked`);
  cached = { at: Date.now(), pages: reportPagesOf(records) }; // app-clock-ok: cache age in this process
  return cached.pages;
}

export type PageJudge = (ipoId: string, url: string, html: string) => Promise<boolean>;
export type NamedPageCheck = (ipoId: string, url: string) => Promise<boolean>;
type ListPages = () => Promise<readonly ReportPage[]>;
type LoadRows = (db: never) => Promise<StoredRow[]>;

/**
 * The list check as if `url` were this row's link. The stored link says nothing about another page: a page the row
 * is about to be read from must itself be free of other holders and of a same-name earlier offering.
 */
function checkAsLinked(rows: readonly StoredRow[], pages: readonly ReportPage[], ipoId: string, url: string) {
  const asLinked = rows.map((r) => (r.id === ipoId ? { ...r, verifierUrl: url, inScope: true } : r));
  return planLinkedPageChecks(asLinked, pages, foldListIdentity).find((d) => d.row.id === ipoId);
}

export type StoredPageVerdict = { pageId: string; pageVerdict: 'PASS' | 'FAIL' | null };

/**
 * Why a page found by company NAME cannot be used for this row, or null. A relaunch carries the earlier offering's
 * name and company ISIN, so the name proves nothing: the page must be the stored link, share the row's dates, or
 * carry the row's ISIN. The ISIN counts only when no date can be compared, and for an UPCOMING row only when the
 * page's close date is known and not past. Neither the stored link nor the ISIN outranks dates that contradict the
 * row, or a stored FAIL verdict for that page (OD-252).
 */
export function namedPageRefusal(rows: readonly StoredRow[], pages: readonly ReportPage[], ipoId: string, url: string, today: string, verdict?: StoredPageVerdict): string | null {
  const row = rows.find((r) => r.id === ipoId);
  const pageId = pageIdOfLink(url);
  if (!row || !pageId) return 'no stored row or no page link to judge';
  const check = checkAsLinked(rows, pages, ipoId, url);
  if (check && (check.verdict === 'LINK_PAGE_SHARED' || check.verdict === 'LINK_NAMESAKE_WINDOW')) return check.reason;
  if (verdict?.pageId === pageId && verdict.pageVerdict === 'FAIL') return `page ${pageId} failed its page score for this row`;
  const page = pages.find((p) => p.pageId === pageId);
  if (page && windowsContradict(row, page)) return `page ${pageId} is for ${page.openDate ?? '?'} to ${page.closeDate ?? '?'}, which contradicts the row's dates`;
  if (pageIdOfLink(row.verifierUrl) === pageId) return null;
  if (page) {
    if (windowAgreement(row, page) !== null || sharesADate(row, scorePageOf(page))) return null;
    // Dates both sides know and that disagree are a different offering; the company ISIN never outranks them.
    const datesDiffer = !!(row.openDate && page.openDate) || !!(row.closeDate && page.closeDate);
    const windowOpen = row.status !== 'UPCOMING' || (!!page.closeDate && page.closeDate >= today);
    if (!datesDiffer && windowOpen && page.isin && row.isin === page.isin) return null;
  }
  return `page ${pageId} matches the name only: no stored link, date or ISIN proves it`;
}

const istToday = (): string => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10); // app-clock-ok: IST calendar day

/** The check a fill makes before using a list row it found by name. False = take nothing from that row or its page. */
export function makeNamedPageCheck(
  db: IdentityDb,
  listPages: ListPages = readListPages,
  loadRows: LoadRows = loadPageLinkRows as LoadRows,
  today: () => string = istToday
): NamedPageCheck {
  return async (ipoId, url) => {
    const [rows, pages, verdicts] = await Promise.all([loadRows(db as never), listPages(), loadPageVerdicts(db)]);
    const why = namedPageRefusal(rows, pages, ipoId, url, today(), verdicts.get(ipoId));
    if (why) logger.warn({ ipoId, url, why }, 'Page link gate: name-matched page not used for this IPO');
    return why === null;
  };
}

export function makePageJudge(db: IdentityDb, listPages: ListPages = readListPages, loadRows: LoadRows = loadPageLinkRows as LoadRows): PageJudge {
  return (ipoId, url, html) =>
    judgeFetchedPage(db, ipoId, url, html, async () => {
      const [rows, pages] = await Promise.all([loadRows(db as never), listPages()]);
      return checkAsLinked(rows, pages, ipoId, url);
    });
}
