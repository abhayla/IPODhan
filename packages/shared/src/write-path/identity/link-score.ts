// OD-250: the one score used to link a stored IPO to a list page and (OD-252) to judge a stored link.
// Ported from the measured script (/mnt/project-files/identity/link-scoring-eval-2026-12-18.py): the points
// live in identity_rules. Pure; no dates are read through a local-time parse.
import type { IdentityRules } from './rules';

const ABBREVIATIONS: Record<string, string> = {
  amc: 'asset management company', pru: 'prudential', pvt: 'private', ltd: 'limited', inds: 'industries',
  ind: 'industries', tech: 'technologies', corp: 'corporation', intl: 'international', infra: 'infrastructure',
  engg: 'engineering', co: 'company',
};
const NOISE = new Set(['limited', 'private', 'ipo', 'the', 'and', 'company']);

export function foldForScore(name: string | null | undefined): string {
  const words = (name ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  return words.flatMap((w) => (ABBREVIATIONS[w] ?? w).split(' ')).filter((w) => !NOISE.has(w)).join(' ');
}

/** Ratcliff/Obershelp matched length (Python difflib's ratio), for the short company names compared here. */
function matchedLength(a: string, b: string): number {
  if (!a || !b) return 0;
  let best = 0, ai = 0, bi = 0;
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const row = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] !== b[j - 1]) continue;
      row[j] = prev[j - 1] + 1;
      if (row[j] > best) { best = row[j]; ai = i - best; bi = j - best; }
    }
    prev = row;
  }
  if (best === 0) return 0;
  return best + matchedLength(a.slice(0, ai), b.slice(0, bi)) + matchedLength(a.slice(ai + best), b.slice(bi + best));
}

/** 0..1: the larger of the character ratio and the token overlap of the two folded names. */
export function nameSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  const x = foldForScore(a), y = foldForScore(b);
  if (!x || !y) return 0;
  const ratio = (2 * matchedLength(x, y)) / (x.length + y.length);
  const tx = new Set(x.split(' ')), ty = new Set(y.split(' '));
  const both = [...tx].filter((t) => ty.has(t)).length;
  return Math.max(ratio, both / new Set([...tx, ...ty]).size);
}

/** Whole days from b to a for two ISO days; null when either is missing or not a date. */
export function daysBetweenIso(a: string | null | undefined, b: string | null | undefined): number | null {
  if (!a || !b) return null;
  const x = Date.parse(`${a.slice(0, 10)}T00:00:00Z`), y = Date.parse(`${b.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(x) && Number.isFinite(y) ? Math.round((x - y) / 86_400_000) : null;
}

export interface ScoreSubject {
  name: string;
  openDate?: string | null;
  closeDate?: string | null;
  listingDate?: string | null;
  isin?: string | null;
  segment?: string | null;
  /** Total issue size in rupees. */
  issueSize?: number | null;
  /**
   * OD-211 as a score input: a closed or listed row whose open date no exchange or document stands behind, with the
   * page's exact close date, is not penalised for a differing open date.
   */
  openDateUnwitnessed?: boolean;
}

export interface ScorePage {
  name: string;
  /** A second printed name of the same issue (report 82 `~compare_name`). */
  altName?: string | null;
  openDate?: string | null;
  closeDate?: string | null;
  listingDate?: string | null;
  isin?: string | null;
  segment?: string | null;
  issueSize?: number | null;
}

export interface LinkScore { score: number; name: number }

const upper = (s: string | null | undefined) => (s ?? '').trim().toUpperCase();

/** A split or consolidation reissues the equity ISIN: same issuer (INE + 4) and type 01, new serial and check digit. */
const reissued = (a: string, b: string) => a.length === 12 && b.length === 12 && a.slice(7, 9) === '01' && a.slice(0, 9) === b.slice(0, 9);

/** "AceVector (Snapdeal)" without the bracket. Null when there is none at the end of the name. */
const withoutTradeName = (name: string) => {
  const bare = name.replace(/\([^()]*\)(?=\s*(?:ltd\.?|limited)?\s*$)/i, ' ');
  return bare === name ? null : bare;
};

export function scoreLink(row: ScoreSubject, page: ScorePage, r: IdentityRules): LinkScore {
  const ours = upper(row.isin), theirs = upper(page.isin);
  const sameIsin = !!ours && ours === theirs;
  const changedIsin = !sameIsin && reissued(ours, theirs);
  const listingSame = daysBetweenIso(row.listingDate, page.listingDate) === 0;
  const printed = [page.name, page.altName].filter((n): n is string => !!n);
  // OD-362: a bracketed trade name is read past only when another key also agrees, never on the name alone.
  if (sameIsin || changedIsin || listingSame) printed.push(...printed.map(withoutTradeName).filter((n): n is string => !!n));
  const name = Math.max(0, ...printed.map((n) => nameSimilarity(row.name, n)));
  let score = name >= 0.97 ? r['link.name_097'] : name >= 0.9 ? r['link.name_090'] : name >= 0.8 ? r['link.name_080'] : name >= r['link.name_min'] ? r['link.name_070'] : r['link.name_below'];
  const open = daysBetweenIso(row.openDate, page.openDate);
  const close = daysBetweenIso(row.closeDate, page.closeDate);
  if (open !== null) {
    const rescued = open !== 0 && row.openDateUnwitnessed === true && close === 0;
    if (!rescued) score += open === 0 ? r['link.open_same'] : Math.abs(open) === 1 ? r['link.open_one_day'] : Math.abs(open) > 3 ? r['link.open_far'] : r['link.open_near'];
  }
  if (close !== null) score += close === 0 ? r['link.close_same'] : Math.abs(close) === 1 ? r['link.close_one_day'] : r['link.close_differs'];
  if (ours && theirs && !changedIsin) score += sameIsin ? r['link.isin_same'] : r['link.isin_differs'];
  if (row.segment && page.segment && row.segment.toUpperCase() !== page.segment.toUpperCase()) score += r['link.segment_differs'];
  if (row.issueSize && page.issueSize) {
    score += Math.abs(row.issueSize - page.issueSize) / page.issueSize < r['link.size_tolerance'] ? r['link.size_within'] : r['link.size_outside'];
  }
  if (listingSame) score += r['link.listing_same'];
  return { score, name };
}

export type LinkPick<P> =
  | { verdict: 'LINK'; page: P; score: number; runnerUp: number | null }
  | { verdict: 'HELD'; reason: 'BELOW_SCORE' | 'NO_CLEAR_LEAD'; best: P; score: number; runnerUp: number | null }
  | { verdict: 'NO_NAME_MATCH' };

/** OD-250: link only a best score of at least min_score that is at least min_margin ahead of every other page. */
export function pickLink<P extends ScorePage>(row: ScoreSubject, pages: readonly P[], r: IdentityRules): LinkPick<P> {
  const scored = pages.map((page) => ({ page, ...scoreLink(row, page, r) })).sort((a, b) => b.score - a.score);
  const best = scored.find((s) => s.name >= r['link.name_min']);
  if (!best) return { verdict: 'NO_NAME_MATCH' };
  const runnerUp = scored.find((s) => s !== best)?.score ?? null;
  if (best.score < r['link.min_score']) return { verdict: 'HELD', reason: 'BELOW_SCORE', best: best.page, score: best.score, runnerUp };
  if (runnerUp !== null && best.score - runnerUp < r['link.min_margin']) return { verdict: 'HELD', reason: 'NO_CLEAR_LEAD', best: best.page, score: best.score, runnerUp };
  return { verdict: 'LINK', page: best.page, score: best.score, runnerUp };
}

export type LinkJudgement =
  | { safe: true; verdict: 'PASS' | 'KEPT_PASS'; score: number | null }
  | { safe: false; verdict: 'FAIL' | 'KEPT_FAIL' | 'NEVER_JUDGED' | 'NO_SECOND_SOURCE'; score: number | null };

/**
 * OD-252: a stored link is judged by scoring the linked page itself. `page` null = it could not be read or parsed:
 * the last verdict stands, and a row never judged is unsafe. A row with no second source (no exchange identifier)
 * takes no new value from the link whatever the score.
 */
export function judgeStoredLink(
  row: ScoreSubject,
  page: ScorePage | null,
  prior: 'PASS' | 'FAIL' | null,
  hasSecondSource: boolean,
  r: IdentityRules
): LinkJudgement {
  if (!page) {
    if (!prior) return { safe: false, verdict: 'NEVER_JUDGED', score: null };
    if (prior === 'FAIL') return { safe: false, verdict: 'KEPT_FAIL', score: null };
    return hasSecondSource ? { safe: true, verdict: 'KEPT_PASS', score: null } : { safe: false, verdict: 'NO_SECOND_SOURCE', score: null };
  }
  const { score, name } = scoreLink(row, page, r);
  if (name < r['link.name_min'] || score < r['link.min_score']) return { safe: false, verdict: 'FAIL', score };
  return hasSecondSource ? { safe: true, verdict: 'PASS', score } : { safe: false, verdict: 'NO_SECOND_SOURCE', score };
}
