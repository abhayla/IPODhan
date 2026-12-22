// The one page judge every fill path uses (OD-252): a page just read is used only when the same list check and the
// same page score that build the unsafe set both allow the row's link. A score alone cannot see a page two rows
// hold, or a relaunch linked to the earlier offering's page.
import { fetchReport82, REPORT82_MIN_ROWS } from './chittorgarh-issue-type-job.js';
import { loadPageLinkRows, reportPagesOf } from './chittorgarh-page-link.js';
import type { ReportPage } from './chittorgarh-page-link-plan.js';
import { planLinkedPageChecks } from './linked-page-check.js';
import { foldListIdentity } from './list-name-fold.js';
import { judgeFetchedPage } from './page-link-judge.js';
import type { IdentityDb } from './identity-db.js';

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

export function makePageJudge(db: IdentityDb, listPages: () => Promise<readonly ReportPage[]> = readListPages): PageJudge {
  return (ipoId, url, html) =>
    judgeFetchedPage(db, ipoId, url, html, async () => {
      const [rows, pages] = await Promise.all([loadPageLinkRows(db as never), listPages()]);
      return planLinkedPageChecks(rows, pages, foldListIdentity).find((d) => d.row.id === ipoId);
    });
}
