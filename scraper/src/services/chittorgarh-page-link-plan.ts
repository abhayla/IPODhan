/**
 * OD-182 (pure): which stored IPO rows that hold no Chittorgarh page link can be linked to a row of
 * Chittorgarh's IPO list (report 82), and why every other row is left alone.
 *
 * OD-250 (design log D41): the page is chosen by the identity score, never by an exact name. It is linked
 * only at `link.min_score` or more and `link.min_margin` ahead of the next page; otherwise it is held.
 * OD-185 (window one day early) and OD-235 (ISIN) are inputs of that score, not rules of their own.
 * A row with no open date is never linked: a relaunch carries the earlier offering's name and company ISIN.
 */
import { chittorgarhPageId, ENDED_STATUSES } from '@ipodhan/shared/repositories';
import { DEFAULT_IDENTITY_RULES, daysBetweenIso, pickLink, scoreLink, type IdentityRules, type ScorePage, type ScoreSubject } from '@ipodhan/shared/write-path';

export const PAGE_LINK_TOOL = 'link-chittorgarh-page-from-report82';

export interface StoredRow {
  id: string;
  slug: string;
  companyName: string;
  status: string;
  openDate: string | null;
  closeDate?: string | null;
  verifierUrl: string | null;
  /** OD-235: the row's ISIN, when stored; a second way to reach a list page when the folded names differ. */
  isin?: string | null;
  held: boolean;
  /** OD-250 score inputs; absent = not scored. */
  listingDate?: string | null;
  segment?: string | null;
  /** Rupees. */
  issueSize?: number | null;
  /**
   * OD-211: true only when no BSE, NSE or document stated this row's open date (no such provenance row and no such
   * witness). Absent means unknown, which is treated as witnessed.
   */
  openDateUnwitnessed?: boolean;
  /** False for a hidden or non-IPO row: it gets no decision but still owns pages and counts as a claimant. */
  inScope?: boolean;
  /** A visible REIT or InvIT row: out of scope for the link pass, checked like any other by the BSE key fill. */
  trustRow?: boolean;
}

export interface ReportPage {
  pageId: string;
  url: string;
  name: string;
  openDate: string | null;
  closeDate?: string | null;
  /** OD-235: the list row's own ISIN (report 82 `~isin`), when it prints one. */
  isin?: string | null;
  altName?: string | null;
  listingDate?: string | null;
  /** Rupees. */
  issueSize?: number | null;
}

export type PageLinkVerdict =
  | 'LINK'
  | 'ENDED'
  | 'KEEP_HELD'
  | 'OTHER_LINK'
  | 'KEY_ON_ROW'
  | 'NO_NAME_MATCH'
  | 'NO_OPEN_DATE'
  | 'SCORE_HELD'
  | 'STORED_AMBIGUOUS'
  | 'PAGE_TAKEN';

/** OD-211: statuses whose stored window is history, so a wrong unwitnessed open date may be linked past. */
export const OD211_STATUSES: readonly string[] = ['CLOSED', 'LISTED'];

export const subjectOf = (row: StoredRow): ScoreSubject => ({
  name: row.companyName,
  openDate: row.openDate,
  closeDate: row.closeDate,
  listingDate: row.listingDate,
  isin: row.isin,
  segment: row.segment,
  issueSize: row.issueSize,
  openDateUnwitnessed: row.openDateUnwitnessed === true && OD211_STATUSES.includes(row.status),
});

export const scorePageOf = (p: ReportPage): ScorePage => ({
  name: p.name, altName: p.altName, openDate: p.openDate, closeDate: p.closeDate, listingDate: p.listingDate, isin: p.isin, issueSize: p.issueSize,
});

/** The link leans on OD-211: the open dates differ and only the unwitnessed exact-close rescue forgives it. */
export function leansOnOd211(row: StoredRow, page: ReportPage): boolean {
  return !!subjectOf(row).openDateUnwitnessed && !!page.openDate && row.openDate !== page.openDate && !!row.closeDate && row.closeDate === page.closeDate;
}

export interface PageLinkDecision {
  /** Set when the link was made under OD-211 (open date differs, unwitnessed, close date agrees). */
  via?: 'OD-211';
  row: StoredRow;
  verdict: PageLinkVerdict;
  reason: string;
  page?: ReportPage;
  /** The chosen (or best held) page's score, and the next page's. */
  score?: number;
  nextScore?: number | null;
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
  read: {
    href: (html: string) => string | undefined;
    text: (html: string) => string;
    openDate: (r: Record<string, unknown>) => string | null;
    closeDate?: (r: Record<string, unknown>) => string | null;
    isin?: (r: Record<string, unknown>) => string | null;
    /** Extra score inputs (OD-250); only values the row prints are kept. */
    extra?: (r: Record<string, unknown>) => Pick<ReportPage, 'altName' | 'listingDate' | 'issueSize'>;
  }
): ReportPage[] {
  const byId = new Map<string, ReportPage>();
  for (const r of records) {
    const html = typeof r.Company === 'string' ? r.Company : '';
    const url = read.href(html);
    const pageId = pageIdOfLink(url);
    const name = read.text(html).replace(/\s+IPO\s*$/i, '').trim();
    if (!url || !pageId || !name) continue;
    const openDate = read.openDate(r);
    const closeDate = read.closeDate ? read.closeDate(r) : undefined;
    const isin = read.isin ? normalizeIsin(read.isin(r)) : null;
    const seen = byId.get(pageId);
    if (!seen) byId.set(pageId, { pageId, url, name, openDate, ...(closeDate !== undefined ? { closeDate } : {}), ...(isin ? { isin } : {}), ...(read.extra ? read.extra(r) : {}) });
    // Two list rows for one page that disagree on a date: that date is not a fact and is blanked. The page is still
    // scored on what is left (name, the other date, ISIN, size) and can still link.
    else {
      if (seen.openDate !== openDate) seen.openDate = null;
      if ((seen.closeDate ?? null) !== (closeDate ?? null)) seen.closeDate = null;
    }
  }
  return [...byId.values()];
}

const ISIN_SHAPE = /^IN[A-Z0-9]{10}$/;
/** OD-235: an ISIN in its one shape (upper case, 12 characters), else null; a malformed value never identifies a page. */
export function normalizeIsin(raw: unknown): string | null {
  const v = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return ISIN_SHAPE.test(v) ? v : null;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The calendar day before an ISO day, by UTC arithmetic on the literal date (no local-time parse). */
export function dayBefore(iso: string | null | undefined): string | null {
  if (!iso || !ISO_DAY.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d - 1));
  if (!Number.isFinite(day.getTime())) return null;
  const two = (n: number) => String(n).padStart(2, '0');
  return `${day.getUTCFullYear()}-${two(day.getUTCMonth() + 1)}-${two(day.getUTCDate())}`;
}

/** How a stored row's window agrees with a list page: the same open date, or the whole window one day early (OD-185). */
export function windowAgreement(row: Pick<StoredRow, 'openDate' | 'closeDate'>, page: Pick<ReportPage, 'openDate' | 'closeDate'>): 'SAME_DAY' | 'ONE_DAY_EARLY' | null {
  if (!row.openDate || !page.openDate) return null;
  if (row.openDate === page.openDate) return 'SAME_DAY';
  if (row.closeDate && page.closeDate && row.openDate === dayBefore(page.openDate) && row.closeDate === dayBefore(page.closeDate)) return 'ONE_DAY_EARLY';
  return null;
}

/**
 * The page closed before this row opened, or opens after this row closed: it cannot be this row's bidding window,
 * however the page was reached. A moved close date or a one-day drift leaves the windows overlapping.
 */
export function windowsContradict(
  row: { openDate?: string | null; closeDate?: string | null },
  page: { openDate?: string | null; closeDate?: string | null }
): boolean {
  return !!(row.openDate && page.closeDate && page.closeDate < row.openDate) || !!(row.closeDate && page.openDate && page.openDate > row.closeDate);
}

/**
 * With no close date on the page, `windowsContradict` cannot see an earlier offering. Its open date must then be
 * printed and near the row's (within the score's `open_far`, 3 days), else the link is held.
 */
function noCloseAndOpenUnproven(row: Pick<StoredRow, 'openDate'>, page: { openDate?: string | null; closeDate?: string | null }): boolean {
  if (page.closeDate) return false;
  const days = daysBetweenIso(row.openDate, page.openDate);
  return days === null || Math.abs(days) > 3;
}

/**
 * `rows` = every stored IPO row in scope (linked and unlinked); `boundElsewhere` = page id -> ipo id
 * for every ACTIVE or SUPERSEDED CG_PAGE_ID source key. Only unlinked rows get a decision.
 */
export function planPageLinks(
  rows: readonly StoredRow[],
  pages: readonly ReportPage[],
  boundElsewhere: ReadonlyMap<string, string>,
  fold: (name: string) => string,
  /** Rows that already carry a CG_PAGE_ID key in ANY state (a disputed or admin-removed key is a decision, not a gap). */
  rowsWithKey: ReadonlySet<string> = new Set(),
  rules: IdentityRules = DEFAULT_IDENTITY_RULES
): PageLinkDecision[] {
  const pagesByFold = new Map<string, ReportPage[]>();
  for (const p of pages) {
    const k = fold(p.name);
    if (k) pagesByFold.set(k, [...(pagesByFold.get(k) ?? []), p]);
  }
  const pagesByIsin = new Map<string, ReportPage[]>();
  for (const p of pages) {
    const i = normalizeIsin(p.isin);
    if (i) pagesByIsin.set(i, [...(pagesByIsin.get(i) ?? []), p]);
  }
  /** Pages that carry the row's folded name, else its own ISIN: the twins that contest a page whatever they score. */
  const reachOf = (r: Pick<StoredRow, 'companyName' | 'isin'>): ReportPage[] => {
    const k = fold(r.companyName);
    const byName = k ? pagesByFold.get(k) ?? [] : [];
    if (byName.length > 0) return byName;
    const i = normalizeIsin(r.isin);
    return i ? pagesByIsin.get(i) ?? [] : [];
  };
  const scored = pages.map((page) => ({ ...scorePageOf(page), source: page }));
  const linkedPageOwner = new Map<string, string>();
  for (const r of rows) {
    const id = pageIdOfLink(r.verifierUrl);
    if (id) linkedPageOwner.set(id, r.id);
  }

  // Every unlinked row that could be a page's IPO claims it, whatever its own verdict (held, locked, ended,
  // hidden): a twin the tool will not write still makes the page ambiguous.
  const claims = new Map<string, number>();
  for (const r of rows) {
    if (pageIdOfLink(r.verifierUrl)) continue;
    const mine = new Set<string>();
    // An open date alone (same day, or one day early) is enough to contest: a twin with no close date still claims.
    for (const p of reachOf(r)) if (p.openDate && r.openDate && (r.openDate === p.openDate || r.openDate === dayBefore(p.openDate))) mine.add(p.pageId);
    // By score a row claims only the pages it cannot itself tell apart: its best and any under `min_margin` behind.
    const byScore = r.openDate
      ? scored
          .filter((p) => !windowsContradict(r, p) && !noCloseAndOpenUnproven(r, p))
          .map((p) => ({ pageId: p.source.pageId, ...scoreLink(subjectOf(r), p, rules) }))
          .filter((s) => s.name >= rules['link.name_min'] && s.score >= rules['link.min_score'])
      : [];
    const top = Math.max(...byScore.map((s) => s.score));
    for (const s of byScore) if (top - s.score < rules['link.min_margin']) mine.add(s.pageId);
    for (const id of mine) claims.set(id, (claims.get(id) ?? 0) + 1);
  }

  const first: PageLinkDecision[] = [];
  for (const row of rows) {
    if (pageIdOfLink(row.verifierUrl) || row.inScope === false) continue;
    const say = (verdict: PageLinkVerdict, reason: string, more: Pick<PageLinkDecision, 'page' | 'score' | 'nextScore' | 'via'> = {}) => first.push({ row, verdict, reason, ...more });
    if (ENDED_STATUSES.includes(row.status)) { say('ENDED', 'offering ended; its keys would be released'); continue; }
    if (row.held) { say('KEEP_HELD', 'row is locked or its page link is held by an admin'); continue; }
    if (row.verifierUrl) { say('OTHER_LINK', 'row holds a link that is not a Chittorgarh IPO page; left for review'); continue; }
    if (rowsWithKey.has(row.id)) { say('KEY_ON_ROW', 'row already carries a Chittorgarh page key (any state); left for review'); continue; }
    const pick = pickLink(subjectOf(row), scored, rules);
    if (pick.verdict === 'NO_NAME_MATCH') { say('NO_NAME_MATCH', 'no list page name is close enough to this company name'); continue; }
    if (!row.openDate) { say('NO_OPEN_DATE', 'stored row has no open date; a name alone never links'); continue; }
    const page = (pick.verdict === 'LINK' ? pick.page : pick.best).source;
    const found = { page, score: pick.score, nextScore: pick.runnerUp };
    const figures = `page ${page.pageId} "${page.name}" (${page.openDate ?? 'no date'}) scores ${pick.score}, next ${pick.runnerUp ?? 'none'}`;
    if (pick.verdict === 'HELD') { say('SCORE_HELD', `${pick.reason}: ${figures}`, found); continue; }
    if (windowsContradict(row, page)) { say('SCORE_HELD', `page dates contradict the row's: ${figures}`, found); continue; }
    if (noCloseAndOpenUnproven(row, page)) { say('SCORE_HELD', `page prints no close date and no open date near the row's: ${figures}`, found); continue; }
    const owner = linkedPageOwner.get(page.pageId) ?? boundElsewhere.get(page.pageId);
    if (owner && owner !== row.id) { say('PAGE_TAKEN', `page ${page.pageId} already belongs to row ${owner}`, found); continue; }
    const od211 = leansOnOd211(row, page);
    say('LINK', od211 ? `OD-211: close date ${row.closeDate} agrees and stored open date ${row.openDate} has no BSE, NSE or document behind it: ${figures}` : figures, { ...found, ...(od211 ? { via: 'OD-211' as const } : {}) });
  }

  // Two unlinked rows reaching one page: the list cannot tell them apart, so neither is linked.
  return first.map((d) =>
    d.verdict === 'LINK' && d.page && (claims.get(d.page.pageId) ?? 0) > 1
      ? { ...d, verdict: 'STORED_AMBIGUOUS' as const, reason: `${claims.get(d.page.pageId)} stored rows reach page ${d.page.pageId}; neither is linked` }
      : d
  );
}
