// OD-252 (live path): a stored Chittorgarh page link is judged by scoring the linked page itself, not by whether
// the page appears in the list read. The verdicts feed the unsafe-link set every page-keyed write already skips.
import { daysBetweenIso, judgeStoredLink, scoreLink, type IdentityRules, type LinkJudgement, type ScorePage, type ScoreSubject } from '@ipodhan/shared/write-path';
import { sql } from 'drizzle-orm';
import { extractIsinFromDetailHtml, extractIssueSizeRupeesFromDetailHtml, parseTimelineDate, readTimelineDateTexts } from '../scrapers/chittorgarh-detail-fields.js';
import { pageIdOfLink, windowsContradict, type ReportPage, type StoredRow } from './chittorgarh-page-link-plan.js';
import { openDateUnwitnessedSql } from './open-date-witness.js';
import type { LinkedPageDecision, LinkedPageVerdict } from './linked-page-check.js';
import { UNSAFE_LINK_VERDICTS } from './unsafe-link-slugs.js';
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

/** What a stored verdict was read against: the row's dates and link. */
export function judgedRowKey(row: Pick<StoredRow, 'openDate' | 'closeDate' | 'listingDate' | 'verifierUrl'>): string {
  const day = (d: string | null | undefined) => d?.slice(0, 10) ?? '';
  return [day(row.openDate), day(row.closeDate), day(row.listingDate), pageIdOfLink(row.verifierUrl) ?? ''].join('|');
}

export const scorePageOf = (p: ReportPage): ScorePage => ({
  name: p.name, altName: p.altName, openDate: p.openDate, closeDate: p.closeDate, listingDate: p.listingDate, isin: p.isin, issueSize: p.issueSize,
});

/** The facts a detail page prints about its own issue. Null = the page could not be read as an IPO page. */
export function readDetailPage(html: string): ScorePage | null {
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  const h1 = /<h1[^>]*class="(?:[^"]*\s)?title-header(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/h1>/i.exec(clean)?.[1] ?? '';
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
/**
 * Detection verdicts a passing page score overrules: name-only doubts. A shared page stays unsafe whatever it scores,
 * and so does a relaunch's namesake window: the earlier offering's page carries the same name and company ISIN, so
 * it can score far above the threshold.
 */
const OVERRULED: ReadonlySet<LinkedPageVerdict> = new Set<LinkedPageVerdict>(['LINK_NAME_MISMATCH', 'NAME_UNCHECKABLE']);

/** The page's open or close date is the row's own. */
export const sharesADate = (row: Pick<StoredRow, 'openDate' | 'closeDate'>, page: ScorePage | null): boolean =>
  !!page && (daysBetweenIso(row.openDate, page.openDate) === 0 || daysBetweenIso(row.closeDate, page.closeDate) === 0);

/**
 * The linked list page's ISIN, only when that page is this row's own: it scores as this IPO, shares a date, and the
 * link is neither shared nor a relaunch window. Anything else would carry another company's keys onto the row.
 */
export function ownListIsin(row: StoredRow, page: ReportPage, listVerdict: LinkedPageVerdict | undefined, rules: IdentityRules): string | null {
  if (!page.isin || listVerdict === 'LINK_PAGE_SHARED' || listVerdict === 'LINK_NAMESAKE_WINDOW') return null;
  const printed = scorePageOf(page);
  const { score, name } = scoreLink(subjectOf(row), printed, rules);
  return name >= rules['link.name_min'] && score >= rules['link.min_score'] && sharesADate(row, printed) ? page.isin : null;
}

/**
 * Pure: the list-check decision with the page score applied to it. A name doubt is cleared only when the page also
 * shares a date: a relaunch's earlier page with a misspelt name scores high on name and ISIN alone.
 */
export function applyJudgement(d: LinkedPageDecision, j: LinkJudgement, datesAgree = false): LinkedPageDecision {
  if (d.verdict === 'LINK_PAGE_SHARED') return d;
  const score = j.score === null ? 'not read' : String(j.score);
  if (!j.safe) return { ...d, verdict: FAILED[j.verdict as keyof typeof FAILED], reason: `${j.verdict} (page score ${score}); list check: ${d.reason}` };
  return datesAgree && OVERRULED.has(d.verdict) ? { ...d, verdict: 'LINK_OK', reason: `page score ${score} passes; list check: ${d.reason}` } : d;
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
  const priorOf = (d: LinkedPageDecision) => {
    const prior = stored.get(d.row.id);
    return prior?.pageId === pageIdOfLink(d.row.verifierUrl) ? prior : undefined;
  };
  // Pages outside the list are read themselves: the longest-unread first (never read before all), within the per-run
  // cap, so a verdict is retried and a page that never parses cannot take every read.
  const toRead = new Set(
    (deps.fetchDetailHtml ? deps.checks : [])
      .filter((d) => d.verdict !== 'LINK_PAGE_SHARED' && d.row.verifierUrl && pageIdOfLink(d.row.verifierUrl) && !byId.has(pageIdOfLink(d.row.verifierUrl) as string))
      .sort((x, y) => (priorOf(x)?.attemptedAt ?? '').localeCompare(priorOf(y)?.attemptedAt ?? ''))
      .slice(0, rules['link.page_reads_per_run'])
      .map((d) => d.row.id)
  );
  const out: LinkedPageDecision[] = [];
  for (const d of deps.checks) {
    const pageId = pageIdOfLink(d.row.verifierUrl);
    if (!pageId || d.verdict === 'LINK_PAGE_SHARED') { out.push(d); continue; }
    const listed = byId.get(pageId);
    let page: ScorePage | null = listed ? scorePageOf(listed) : null;
    let readFailed = false;
    const priorVerdict = priorOf(d)?.pageVerdict ?? null;
    if (!page && toRead.has(d.row.id)) {
      try {
        page = readDetailPage(await deps.fetchDetailHtml!(d.row.verifierUrl as string));
        readFailed = page === null;
        if (readFailed) logger.warn({ slug: d.row.slug, pageId }, 'Page link judge: linked page not recognised as an IPO page (layout changed?)');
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
      await savePageVerdict(deps.db, d.row.id, pageId, pageVerdict, j.score, judgedRowKey(d.row));
    }
    const judged = applyJudgement(d, j, sharesADate(d.row, page));
    // Dates that contradict the row outrank any score: this set is what the bulk list fills skip.
    out.push(page && windowsContradict(d.row, page) ? { ...judged, verdict: 'LINK_SCORE_FAIL', reason: `the page dates contradict the row's; ${judged.reason}` } : judged);
  }
  return out;
}

/**
 * The same judgement for one page just read, against the stored row. `listCheck` gives the row's list-check decision
 * (shared page, relaunch, name doubt); it is applied exactly as the list pass applies it. False = write nothing.
 * Call it through makePageJudge.
 */
export async function judgeFetchedPage(
  db: IdentityDb,
  ipoId: string,
  url: string,
  html: string,
  listCheck: () => Promise<LinkedPageDecision | undefined>
): Promise<boolean> {
  const pageId = pageIdOfLink(url);
  if (!pageId) return true;
  const row = sqlRows<Record<string, unknown>>(await db.execute(sql`
    SELECT i.company_name AS "companyName", i.status::text AS status, i.open_date::text AS "openDate", i.close_date::text AS "closeDate",
           i.listing_date::text AS "listingDate", i.verifier_url AS "verifierUrl", i.isin, i.segment::text AS segment, i.issue_size::float8 AS "issueSize",
           ${openDateUnwitnessedSql(sql`i.id`)} AS "openDateUnwitnessed", ${hasSecondSourceSql('i')} AS second
      FROM ipos i WHERE i.id = ${ipoId}`))[0];
  if (!row) return false;
  const rules = await loadIdentityRules(db);
  const stored = (await loadPageVerdicts(db)).get(ipoId);
  const prior = stored?.pageId === pageId ? stored.pageVerdict : null;
  const page = readDetailPage(html);
  if (!page) logger.warn({ ipoId, pageId }, 'Page link judge: linked page not recognised as an IPO page (layout changed?)');
  // The same subject the list pass scores, so the two callers cannot disagree about one row.
  const j = judgeStoredLink(subjectOf(row as unknown as StoredRow), page, prior, row.second === true, rules);
  await savePageVerdict(db, ipoId, pageId, page ? (j.verdict === 'FAIL' ? 'FAIL' : 'PASS') : null, j.score, judgedRowKey(row as unknown as StoredRow));
  // A hidden or non-IPO row has no list decision: the score alone speaks, as for the other fills.
  const listed = await listCheck();
  const verdict = listed ? applyJudgement(listed, j, sharesADate(row as unknown as StoredRow, page)).verdict : null;
  const contradicted = !!page && windowsContradict(row as unknown as StoredRow, page);
  const safe = j.safe && !contradicted && !(verdict && UNSAFE_LINK_VERDICTS.has(verdict));
  if (!safe) logger.warn({ ipoId, pageId, verdict: verdict ?? j.verdict, score: j.score, contradicted }, 'Page link judge: page not used for this IPO (OD-252)');
  return safe;
}
