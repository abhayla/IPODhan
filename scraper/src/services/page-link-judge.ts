// OD-252 (live path): a stored Chittorgarh page link is judged by scoring the linked page itself, not by whether
// the page appears in the list read. The verdicts feed the unsafe-link set every page-keyed write already skips.
import { judgeStoredLink, type IdentityRules, type LinkJudgement, type ScorePage, type ScoreSubject } from '@ipodhan/shared/write-path';
import { sql } from 'drizzle-orm';
import { extractIsinFromDetailHtml, extractIssueSizeRupeesFromDetailHtml, parseTimelineDate, readTimelineDateTexts } from '../scrapers/chittorgarh-detail-fields.js';
import { pageIdOfLink, type ReportPage, type StoredRow } from './chittorgarh-page-link-plan.js';
import type { LinkedPageDecision, LinkedPageVerdict } from './linked-page-check.js';
import { hasSecondSourceSql, loadIdentityRules, loadPageVerdicts, savePageVerdict, sqlRows, type IdentityDb } from './identity-db.js';
import logger from '../utils/logger.js';

export const subjectOf = (row: StoredRow): ScoreSubject => ({
  name: row.companyName,
  openDate: row.openDate,
  closeDate: row.closeDate,
  listingDate: row.listingDate,
  isin: row.isin,
  segment: row.segment,
  issueSize: row.issueSize,
  openDateUnwitnessed: row.openDateUnwitnessed === true && (row.status === 'CLOSED' || row.status === 'LISTED'),
});

export const scorePageOf = (p: ReportPage): ScorePage => ({
  name: p.name, altName: p.altName, openDate: p.openDate, closeDate: p.closeDate, listingDate: p.listingDate, isin: p.isin, issueSize: p.issueSize,
});

/** The facts a detail page prints about its own issue. Null = the page could not be read as an IPO page. */
export function readDetailPage(html: string): ScorePage | null {
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  const h1 = /<h1[^>]*class="title-header"[^>]*>([\s\S]*?)<\/h1>/i.exec(clean)?.[1] ?? '';
  const name = h1.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/\bIPO\b[\s\S]*$/i, '').trim();
  if (!name) return null;
  const day = (title: string) => {
    const texts = [...new Set(readTimelineDateTexts(clean, title).map((t) => t.trim()))];
    return texts.length === 1 ? parseTimelineDate(texts[0]) : null;
  };
  return { name, openDate: day('IPO Open Date'), closeDate: day('Close date'), isin: extractIsinFromDetailHtml(clean), issueSize: extractIssueSizeRupeesFromDetailHtml(clean) };
}

const FAILED: Record<Exclude<LinkJudgement['verdict'], 'PASS' | 'KEPT_PASS'>, LinkedPageVerdict> = {
  FAIL: 'LINK_SCORE_FAIL', KEPT_FAIL: 'LINK_SCORE_FAIL', NEVER_JUDGED: 'LINK_NEVER_JUDGED', NO_SECOND_SOURCE: 'NO_SECOND_SOURCE',
};
/** Detection verdicts a passing page score overrules. A shared page stays unsafe whatever it scores. */
const OVERRULED: ReadonlySet<LinkedPageVerdict> = new Set<LinkedPageVerdict>(['LINK_NAME_MISMATCH', 'NAME_UNCHECKABLE', 'LINK_NAMESAKE_WINDOW']);

/** Pure: the list-check decision with the page score applied to it. */
export function applyJudgement(d: LinkedPageDecision, j: LinkJudgement): LinkedPageDecision {
  if (d.verdict === 'LINK_PAGE_SHARED') return d;
  const score = j.score === null ? 'not read' : String(j.score);
  if (!j.safe) return { ...d, verdict: FAILED[j.verdict as keyof typeof FAILED], reason: `${j.verdict} (page score ${score}); list check: ${d.reason}` };
  return OVERRULED.has(d.verdict) ? { ...d, verdict: 'LINK_OK', reason: `page score ${score} passes; list check: ${d.reason}` } : d;
}

export interface JudgeDeps {
  db: IdentityDb;
  checks: readonly LinkedPageDecision[];
  pages: readonly ReportPage[];
  /** False = decide only, store nothing. */
  apply: boolean;
  /** Reads a linked page the list no longer holds. Absent = those rows keep their last verdict. */
  fetchDetailHtml?: (url: string) => Promise<string>;
}

export async function judgeLinkedChecks(deps: JudgeDeps): Promise<LinkedPageDecision[]> {
  if (deps.checks.length === 0) return [];
  const rules: IdentityRules = await loadIdentityRules(deps.db);
  const stored = await loadPageVerdicts(deps.db);
  const second = new Set(sqlRows<{ id: string }>(await deps.db.execute(sql`SELECT i.id::text AS id FROM ipos i WHERE ${hasSecondSourceSql('i')}`)).map((r) => r.id));
  const byId = new Map(deps.pages.map((p) => [p.pageId, p]));
  let reads = 0;
  const out: LinkedPageDecision[] = [];
  for (const d of deps.checks) {
    const pageId = pageIdOfLink(d.row.verifierUrl);
    if (!pageId || d.verdict === 'LINK_PAGE_SHARED') { out.push(d); continue; }
    const listed = byId.get(pageId);
    let page: ScorePage | null = listed ? scorePageOf(listed) : null;
    let readFailed = false;
    const prior = stored.get(d.row.id);
    const priorVerdict = prior?.pageId === pageId ? prior.pageVerdict : null;
    // A page outside the list is read itself, never-judged rows first in line within the per-run cap.
    if (!page && deps.fetchDetailHtml && reads < rules['link.page_reads_per_run'] && d.row.verifierUrl && !priorVerdict) {
      reads++;
      try {
        page = readDetailPage(await deps.fetchDetailHtml(d.row.verifierUrl));
        readFailed = page === null;
      } catch (error) {
        readFailed = true;
        logger.warn({ slug: d.row.slug, pageId, error: error instanceof Error ? error.message : String(error) }, 'Page link judge: linked page could not be read');
      }
    }
    // The list row and no page: a namesake verdict has nothing to overrule it with.
    if (!page && d.verdict === 'LINK_NAMESAKE_WINDOW') { out.push(d); continue; }
    const j = judgeStoredLink(subjectOf(d.row), page, priorVerdict, second.has(d.row.id), rules);
    if (deps.apply && (page || readFailed)) {
      const pageVerdict = page ? (j.verdict === 'FAIL' ? 'FAIL' : 'PASS') : null;
      await savePageVerdict(deps.db, d.row.id, pageId, pageVerdict, j.score);
    }
    out.push(applyJudgement(d, j));
  }
  return out;
}

/** The same judgement for one page the field-plan walk has just read, against the stored row. False = write nothing from it. */
export async function judgeFetchedPage(db: IdentityDb, ipoId: string, url: string, html: string): Promise<boolean> {
  const pageId = pageIdOfLink(url);
  if (!pageId) return true;
  const row = sqlRows<Record<string, unknown>>(await db.execute(sql`
    SELECT i.company_name AS name, i.status::text AS status, i.open_date::text AS "openDate", i.close_date::text AS "closeDate", i.isin,
           i.segment::text AS segment, i.issue_size::float8 AS "issueSize", ${hasSecondSourceSql('i')} AS second
      FROM ipos i WHERE i.id = ${ipoId}`))[0];
  if (!row) return false;
  const rules = await loadIdentityRules(db);
  const stored = (await loadPageVerdicts(db)).get(ipoId);
  const prior = stored?.pageId === pageId ? stored.pageVerdict : null;
  const page = readDetailPage(html);
  const j = judgeStoredLink(
    { name: String(row.name), openDate: (row.openDate as string | null) ?? null, closeDate: (row.closeDate as string | null) ?? null, isin: (row.isin as string | null) ?? null, segment: (row.segment as string | null) ?? null, issueSize: (row.issueSize as number | null) ?? null },
    page, prior, row.second === true, rules
  );
  await savePageVerdict(db, ipoId, pageId, page ? (j.verdict === 'FAIL' ? 'FAIL' : 'PASS') : null, j.score);
  if (!j.safe) logger.warn({ ipoId, pageId, verdict: j.verdict, score: j.score }, 'Page link judge: page not used for this IPO (OD-252)');
  return j.safe;
}
