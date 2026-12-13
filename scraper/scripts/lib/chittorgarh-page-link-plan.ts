/**
 * OD-182 (pure): which stored IPO rows that hold no Chittorgarh page link can be linked to a row of
 * Chittorgarh's IPO list (report 82), and why every other row is left alone.
 *
 * A link is identity, so it needs two facts that agree and no ambiguity on either side: the folded
 * company name (the repo's one identity fold) AND the same open date. A name alone never links.
 */
import { chittorgarhPageId, ENDED_STATUSES } from '@ipodhan/shared/repositories';

export const PAGE_LINK_TOOL = 'link-chittorgarh-page-from-report82';

export interface StoredRow {
  id: string;
  slug: string;
  companyName: string;
  status: string;
  openDate: string | null;
  verifierUrl: string | null;
  held: boolean;
}

export interface ReportPage {
  pageId: string;
  url: string;
  name: string;
  openDate: string | null;
}

export type PageLinkVerdict =
  | 'LINK'
  | 'ENDED'
  | 'KEEP_HELD'
  | 'NO_NAME_MATCH'
  | 'NO_OPEN_DATE'
  | 'OPEN_DATE_DIFFERS'
  | 'REPORT_AMBIGUOUS'
  | 'STORED_AMBIGUOUS'
  | 'PAGE_TAKEN';

export interface PageLinkDecision {
  row: StoredRow;
  verdict: PageLinkVerdict;
  reason: string;
  page?: ReportPage;
}

/** chittorgarh.com hosts only; a page id inside any other URL is not this identity. */
export function pageIdOfLink(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host !== 'chittorgarh.com' && !host.endsWith('.chittorgarh.com')) return null;
  } catch {
    return null;
  }
  return chittorgarhPageId(url);
}

/** Report rows reduced to pages; a row with no usable link or name is dropped, one page id is kept once. */
export function collectReportPages(
  records: ReadonlyArray<Record<string, unknown>>,
  read: { href: (html: string) => string | undefined; text: (html: string) => string; openDate: (r: Record<string, unknown>) => string | null }
): ReportPage[] {
  const byId = new Map<string, ReportPage>();
  for (const r of records) {
    const html = typeof r.Company === 'string' ? r.Company : '';
    const url = read.href(html);
    const pageId = pageIdOfLink(url);
    const name = read.text(html).replace(/\s+IPO\s*$/i, '').trim();
    if (!url || !pageId || !name) continue;
    if (!byId.has(pageId)) byId.set(pageId, { pageId, url, name, openDate: read.openDate(r) });
  }
  return [...byId.values()];
}

/**
 * `rows` = every stored IPO row in scope (linked and unlinked); `boundElsewhere` = page id -> ipo id
 * for every ACTIVE or SUPERSEDED CG_PAGE_ID source key. Only unlinked rows get a decision.
 */
export function planPageLinks(
  rows: readonly StoredRow[],
  pages: readonly ReportPage[],
  boundElsewhere: ReadonlyMap<string, string>,
  fold: (name: string) => string
): PageLinkDecision[] {
  const pagesByFold = new Map<string, ReportPage[]>();
  for (const p of pages) {
    const k = fold(p.name);
    if (k) pagesByFold.set(k, [...(pagesByFold.get(k) ?? []), p]);
  }
  const linkedPageOwner = new Map<string, string>();
  for (const r of rows) {
    const id = pageIdOfLink(r.verifierUrl);
    if (id) linkedPageOwner.set(id, r.id);
  }

  const first: PageLinkDecision[] = [];
  for (const row of rows) {
    if (pageIdOfLink(row.verifierUrl)) continue;
    const say = (verdict: PageLinkVerdict, reason: string, page?: ReportPage) => first.push({ row, verdict, reason, page });
    if (ENDED_STATUSES.includes(row.status)) { say('ENDED', 'offering ended; its keys would be released'); continue; }
    if (row.held) { say('KEEP_HELD', 'row is locked or its page link is held by an admin'); continue; }
    const key = fold(row.companyName);
    const named = key ? pagesByFold.get(key) ?? [] : [];
    if (named.length === 0) { say('NO_NAME_MATCH', 'no list row folds to this company name'); continue; }
    if (!row.openDate) { say('NO_OPEN_DATE', 'stored row has no open date; a name alone never links'); continue; }
    const sameDay = named.filter((p) => p.openDate === row.openDate);
    if (sameDay.length === 0) {
      say('OPEN_DATE_DIFFERS', `list says ${named.map((p) => `${p.openDate ?? 'no date'} (#${p.pageId})`).join(', ')}, stored ${row.openDate}`);
      continue;
    }
    if (sameDay.length > 1) { say('REPORT_AMBIGUOUS', `pages ${sameDay.map((p) => p.pageId).join(', ')} share this name and open date`); continue; }
    const page = sameDay[0];
    const owner = linkedPageOwner.get(page.pageId) ?? boundElsewhere.get(page.pageId);
    if (owner && owner !== row.id) { say('PAGE_TAKEN', `page ${page.pageId} already belongs to row ${owner}`, page); continue; }
    say('LINK', `name and open date ${row.openDate} agree with page ${page.pageId}`, page);
  }

  // Two unlinked rows reaching one page: the list cannot tell them apart, so neither is linked.
  const claims = new Map<string, number>();
  for (const d of first) if (d.verdict === 'LINK' && d.page) claims.set(d.page.pageId, (claims.get(d.page.pageId) ?? 0) + 1);
  return first.map((d) =>
    d.verdict === 'LINK' && d.page && (claims.get(d.page.pageId) ?? 0) > 1
      ? { ...d, verdict: 'STORED_AMBIGUOUS' as const, reason: `${claims.get(d.page.pageId)} stored rows reach page ${d.page.pageId}; neither is linked` }
      : d
  );
}
