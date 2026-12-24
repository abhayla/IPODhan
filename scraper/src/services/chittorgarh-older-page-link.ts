/**
 * OD-325: the daily page-link pass reads report 82 back 420 days, so an older listed IPO never got its Chittorgarh
 * page link and the value fill, which reads only linked pages, could not correct its unproven figures (OD-309).
 * This links exactly those rows from Chittorgarh's yearly lists, by the same name and open-date rules.
 */
import { applyPageLink, loadPageLinkKeys, loadPageLinkRows } from './chittorgarh-page-link.js';
import { planPageLinks, type PageLinkDecision, type ReportPage, type StoredRow } from './chittorgarh-page-link-plan.js';
import { foldListIdentity } from './list-name-fold.js';
import { CHITTORGARH_LISTING_REPORT_URL } from './write-source-claims.js';

export const OLDER_PAGE_LINK_TOOL = 'chittorgarh-older-page-link';

export interface OlderPageLinkDeps {
  /** IPO ids that hold an unproven figure and have no page link. */
  loadWanted: () => Promise<ReadonlySet<string>>;
  /** Every stored row: the others still count as owners and claimants of a page. */
  loadRows: () => Promise<StoredRow[]>;
  loadKeys: () => Promise<{ bound: Map<string, string>; rowsWithKey: Set<string> }>;
  fetchYear: (year: number) => Promise<ReportPage[]>;
  /** False = the row changed or the writer refused the link; planned again next time. */
  apply: (row: StoredRow, page: ReportPage) => Promise<boolean>;
}

export interface OlderPageLinkResult {
  wanted: number;
  linked: string[];
  notLinked: Array<{ slug: string; verdict: PageLinkDecision['verdict']; reason: string }>;
  failed: string[];
}

export function yearPagesOf(records: ReadonlyArray<Record<string, unknown>>): ReportPage[] {
  const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
  return records.flatMap((r) => {
    const pageId = String(r['~id'] ?? '');
    const folder = String(r['~urlrewrite_folder_name'] ?? '');
    const name = String(r.Company ?? '').replace(/\s+IPO\s*$/i, '').trim();
    if (!pageId || !folder || !name) return [];
    return [{ pageId, name, openDate: day(r['~Issue_Open_Date']), closeDate: day(r['~Issue_Close_Date']), url: `https://www.chittorgarh.com/ipo/${folder}/${pageId}/` }];
  });
}

/** Report 118: every issue opening in one calendar year, in one answer. */
export async function fetchChittorgarhYearPages(year: number): Promise<ReportPage[]> {
  const url = `${CHITTORGARH_LISTING_REPORT_URL}118/1/10/${year}/${year}-${String((year + 1) % 100).padStart(2, '0')}/0/all/0?search=&v=15-11`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.chittorgarh.com/', Accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Chittorgarh ${year} list answered HTTP ${res.status}`);
  const pages = yearPagesOf(((await res.json()) as { reportTableData?: Array<Record<string, unknown>> }).reportTableData ?? []);
  // A year that has not started listing yet answers with no rows; an empty past year is a failed read.
  if (pages.length === 0 && year < new Date().getUTCFullYear()) throw new Error(`Chittorgarh ${year} list is empty`);
  return pages;
}

export async function linkOlderUnprovenPages(deps: OlderPageLinkDeps): Promise<OlderPageLinkResult> {
  const wanted = await deps.loadWanted();
  const out: OlderPageLinkResult = { wanted: wanted.size, linked: [], notLinked: [], failed: [] };
  if (wanted.size === 0) return out;
  const rows = await deps.loadRows();
  const keys = await deps.loadKeys();
  const years = new Set<number>();
  for (const r of rows) {
    if (!wanted.has(r.id) || !r.openDate) continue;
    // A stored window one day early (OD-185) can sit in the year before its page's.
    for (const shift of [0, 1]) years.add(new Date(Date.parse(r.openDate) + shift * 86_400_000).getUTCFullYear());
  }
  const pages: ReportPage[] = [];
  for (const year of [...years].sort()) pages.push(...(await deps.fetchYear(year)));
  for (const d of planPageLinks(rows, pages, keys.bound, foldListIdentity, keys.rowsWithKey)) {
    if (!wanted.has(d.row.id)) continue;
    if (d.verdict !== 'LINK' || !d.page) {
      out.notLinked.push({ slug: d.row.slug, verdict: d.verdict, reason: d.reason });
      continue;
    }
    try {
      if (await deps.apply(d.row, d.page)) out.linked.push(d.row.slug);
    } catch (e) {
      const cause = (e as { cause?: { code?: string; message?: string } }).cause;
      const why = cause?.code ?? cause?.message;
      out.failed.push(`${d.row.slug}: ${e instanceof Error ? e.message : String(e)}${why ? ` (${why})` : ''}`);
    }
  }
  return out;
}

export function makeOlderPageLinkDeps(args: {
  db: Parameters<typeof loadPageLinkRows>[0];
  redis: Parameters<typeof applyPageLink>[3];
  loadWanted: OlderPageLinkDeps['loadWanted'];
}): OlderPageLinkDeps {
  return {
    loadWanted: args.loadWanted,
    loadRows: () => loadPageLinkRows(args.db),
    loadKeys: () => loadPageLinkKeys(args.db),
    fetchYear: fetchChittorgarhYearPages,
    apply: async (row, page) => (await applyPageLink(args.db, row, page, args.redis, OLDER_PAGE_LINK_TOOL)) !== null,
  };
}
