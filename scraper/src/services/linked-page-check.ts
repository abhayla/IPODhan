// Checks the rows that already carry a Chittorgarh page link (OD-187, tracker B18 part 2). The link pass only
// decides unlinked rows; a link written long ago to the wrong page, or a page claimed by two rows, was never
// looked at again. Pure and detection-only: a wrong link is named for a person, never silently rewritten.
import { pageIdOfLink, windowAgreement, type ReportPage, type StoredRow } from './chittorgarh-page-link-plan.js';

export type LinkedPageVerdict = 'LINK_OK' | 'LINK_NAME_MISMATCH' | 'LINK_RENAMED' | 'LINK_PAGE_SHARED' | 'PAGE_NOT_IN_LIST' | 'NAME_UNCHECKABLE' | 'LINK_NAMESAKE_WINDOW' | 'LINK_SCORE_FAIL' | 'LINK_NEVER_JUDGED' | 'NO_SECOND_SOURCE';

export interface LinkedPageDecision {
  row: StoredRow;
  verdict: LinkedPageVerdict;
  reason: string;
  page?: ReportPage;
  /** LINK_NAMESAKE_WINDOW only: the other list pages of the same name, so an alert can name where to relink. */
  namesakePageIds?: string[];
}

/**
 * For every in-scope row whose link is a Chittorgarh IPO page: LINK_OK when the list page of that id folds to the
 * row's company name, LINK_NAME_MISMATCH when it names another company and the stored window does not agree with the
 * page's, LINK_NAMESAKE_WINDOW when the name agrees but another list page has the same name and the window does not agree (a relaunch), LINK_RENAMED when the name differs but the window agrees (a company renamed after its issue: routine),
 * LINK_PAGE_SHARED when two in-scope rows hold the page, NAME_UNCHECKABLE when a name folds to nothing, and
 * PAGE_NOT_IN_LIST when the list (a limited window) no longer holds the page: the last two are no verdict on the link.
 */
export function planLinkedPageChecks(
  rows: readonly StoredRow[],
  pages: readonly ReportPage[],
  fold: (name: string) => string
): LinkedPageDecision[] {
  const byId = new Map(pages.map((p) => [p.pageId, p]));
  // Fold every page name once: a per-row refold was measured at ~1.6 s for 2000 rows x 1048 pages.
  const idsByFold = new Map<string, string[]>();
  for (const p of pages) {
    const k = fold(p.name);
    if (k) idsByFold.set(k, [...(idsByFold.get(k) ?? []), p.pageId]);
  }
  const holders = new Map<string, number>();
  for (const r of rows) {
    const id = pageIdOfLink(r.verifierUrl);
    // Only rows a person can act on count: a hidden or non-IPO holder never makes a standing alert.
    if (id && r.inScope !== false) holders.set(id, (holders.get(id) ?? 0) + 1);
  }
  const out: LinkedPageDecision[] = [];
  for (const row of rows) {
    const id = pageIdOfLink(row.verifierUrl);
    if (!id || row.inScope === false) continue;
    const page = byId.get(id);
    // Shared comes first: two rows on one page is wrong whether or not the list still holds it.
    if ((holders.get(id) ?? 0) > 1) { out.push({ row, verdict: 'LINK_PAGE_SHARED', reason: `${holders.get(id)} rows hold page ${id}`, page }); continue; }
    // E1684: a same-name list page with another id means a relaunch or duplicate page; the stored link may be the old offering's.
    const a = fold(row.companyName);
    const namesakes = (except: string | null): string[] => (a ? (idsByFold.get(a) ?? []).filter((x) => x !== except) : []);
    if (!page) {
      const other = namesakes(null);
      if (other.length > 0) { out.push({ row, verdict: 'LINK_NAMESAKE_WINDOW', reason: `page ${id} is not in the list but page ${other.join(', ')} carries this name`, namesakePageIds: other }); continue; }
      out.push({ row, verdict: 'PAGE_NOT_IN_LIST', reason: `page ${id} is not in the list read` }); continue;
    }
    const b = fold(page.name);
    if (!a || !b) { out.push({ row, verdict: 'NAME_UNCHECKABLE', reason: `a name folds to nothing ("${row.companyName}" / "${page.name}")`, page }); continue; }
    if (a !== b) {
      const agrees = windowAgreement(row, page) !== null;
      out.push({ row, verdict: agrees ? 'LINK_RENAMED' : 'LINK_NAME_MISMATCH', reason: `row "${row.companyName}" links page ${id} named "${page.name}"${agrees ? ' (same window)' : ''}`, page });
      continue;
    }
    const twins = namesakes(id);
    if (twins.length > 0 && windowAgreement(row, page) === null) {
      out.push({ row, verdict: 'LINK_NAMESAKE_WINDOW', reason: `page ${id} agrees with the name but so does page ${twins.join(', ')}, and the stored window does not agree with page ${id}`, page, namesakePageIds: twins });
      continue;
    }
    out.push({ row, verdict: 'LINK_OK', reason: `page ${id} agrees with the stored name`, page });
  }
  return out;
}
