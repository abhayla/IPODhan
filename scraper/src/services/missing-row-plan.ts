// Which list pages have no stored row at all (OD-187, tracker B5). Pure: the reconcile reports them by
// name and page id so a missing IPO is a named item, never a bare count (signal-ownership R1). Creating
// the row is a separate step that needs the status rule (OD-190: LISTED only on evidence).
import { pageIdOfLink, dayBefore, normalizeIsin, type ReportPage, type StoredRow } from './chittorgarh-page-link-plan.js';

export type MissingRowVerdict = 'MISSING_CLOSED' | 'NOT_YET_CLOSED' | 'NO_DATES';

export interface MissingRowDecision {
  page: ReportPage;
  verdict: MissingRowVerdict;
}

/**
 * A page counts as stored when a row carries its page id, or a row folds to the same company name (or holds the page's ISIN, OD-235) and
 * opened the same day, one day earlier (the one-day-early date class), or has no open date yet.
 * A page with no stored row is missing; whether it is closed is judged on the list's own close date.
 */
export function planMissingRows(
  rows: readonly StoredRow[],
  pages: readonly ReportPage[],
  fold: (name: string) => string,
  today: string
): MissingRowDecision[] {
  const linked = new Set<string>();
  const byName = new Map<string, StoredRow[]>();
  const byIsin = new Map<string, StoredRow[]>();
  for (const r of rows) {
    const id = pageIdOfLink(r.verifierUrl);
    if (id) linked.add(id);
    const k = fold(r.companyName);
    if (k) byName.set(k, [...(byName.get(k) ?? []), r]);
    const i = normalizeIsin(r.isin);
    if (i) byIsin.set(i, [...(byIsin.get(i) ?? []), r]);
  }
  const out: MissingRowDecision[] = [];
  for (const page of pages) {
    if (linked.has(page.pageId)) continue;
    // OD-235: a row that carries the page's ISIN is the same company even when the folded names differ.
    const pageIsin = normalizeIsin(page.isin);
    const sameName = [...(byName.get(fold(page.name)) ?? []), ...(pageIsin ? byIsin.get(pageIsin) ?? [] : [])];
    // Deliberately conservative: a same-name row with no open date hides the page (it may be this very issue with a blank date).
    // A truly missing re-listed twin is missed until that row has a date; a duplicate row would be worse (part 2 creates rows).
    const stored = sameName.some((r) => !r.openDate || !page.openDate || r.openDate === page.openDate || r.openDate === dayBefore(page.openDate));
    if (stored) continue;
    if (!page.openDate || !page.closeDate) out.push({ page, verdict: 'NO_DATES' });
    else out.push({ page, verdict: page.closeDate < today ? 'MISSING_CLOSED' : 'NOT_YET_CLOSED' });
  }
  return out;
}

/** Keeps only the scraped records whose Chittorgarh page id is in `ids` (a record with no page link is dropped). */
export function recordsOfPages<T extends { verifierUrl?: string | null }>(ipos: readonly T[], ids: ReadonlySet<string>): T[] {
  return ipos.filter((ipo) => {
    const id = pageIdOfLink(ipo.verifierUrl);
    return !!id && ids.has(id);
  });
}
