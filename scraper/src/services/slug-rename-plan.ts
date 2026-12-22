/**
 * Slug rename plan (OD-253): a published slug is fixed unless it is provably wrong. Pure; the daily duplicate
 * sweep calls it after the twin merges (MERGE FIRST) and applies only RENAME rows, behind ENABLE_SLUG_RENAME.
 *
 * Truth table, per row whose slug differs from the slug of its name:
 *  BRAND_TEXT      the slug carries "-ipo" text.
 *  TWIN_SUFFIX     the slug is the name's slug plus "-o" or a short number (a 4-digit open year is OD-130, kept).
 *  NAME_CORRECTED  the slug is the previous name's slug, and the name was corrected within 7 days of creation.
 *  none of those:  KEEP, the link stays.
 * A provably wrong slug is still HELD when the row is hidden or locked, was renamed before (it changes once),
 * or the new slug is taken by a live row (merge first), by another IPO's redirect, or by a second rename.
 */
import { generateIPOSlug } from '@ipodhan/shared/utils/slug';

export const NAME_CORRECTION_WINDOW_DAYS = 7;
export const SLUG_RENAME_REASON = 'SLUG_RENAME';
const RENAME_REASONS = new Set([SLUG_RENAME_REASON, 'DECORATED_SLUG_CLEANUP', 'NAME_POLLUTION_CLEANUP']);

export interface SlugRow {
  id: string;
  slug: string;
  companyName: string;
  createdAt: Date | null;
  writeBlocked: boolean;
  /** The last recorded company-name correction, from field_sources; null when none is recorded. */
  previousName: { name: string; at: Date } | null;
}

export interface SlugRedirectRow {
  oldSlug: string;
  ipoId: string;
  reason: string;
}

export type SlugReason = 'BRAND_TEXT' | 'TWIN_SUFFIX' | 'NAME_CORRECTED' | 'NOT_PROVABLY_WRONG';

export interface SlugDecision {
  id: string;
  slug: string;
  newSlug: string;
  reason: SlugReason;
  action: 'RENAME' | 'HOLD' | 'KEEP';
  detail: string;
}

function wrongReason(r: SlugRow, target: string): SlugReason {
  if (/-ipo(-|$)/.test(r.slug)) return 'BRAND_TEXT';
  if (r.slug.startsWith(`${target}-`) && /^(o|\d{1,2})$/.test(r.slug.slice(target.length + 1))) return 'TWIN_SUFFIX';
  const p = r.previousName;
  if (p && r.createdAt && generateIPOSlug(p.name) === r.slug) {
    const days = (p.at.getTime() - r.createdAt.getTime()) / 86_400_000;
    if (days <= NAME_CORRECTION_WINDOW_DAYS) return 'NAME_CORRECTED';
  }
  return 'NOT_PROVABLY_WRONG';
}

export function planSlugRenames(rows: SlugRow[], redirects: SlugRedirectRow[]): SlugDecision[] {
  const holder = new Map(rows.map((r) => [r.slug, r.id]));
  const redirectOwner = new Map(redirects.map((r) => [r.oldSlug, r.ipoId]));
  const renamed = new Set(redirects.filter((r) => RENAME_REASONS.has(r.reason)).map((r) => r.ipoId));
  const out: SlugDecision[] = [];
  for (const r of [...rows].sort((a, b) => a.slug.localeCompare(b.slug))) {
    const target = generateIPOSlug(r.companyName ?? '');
    if (!target || target === r.slug) continue;
    const reason = wrongReason(r, target);
    const d = (action: SlugDecision['action'], detail: string): SlugDecision => ({ id: r.id, slug: r.slug, newSlug: target, reason, action, detail });
    if (reason === 'NOT_PROVABLY_WRONG') out.push(d('KEEP', 'differs from the name but is not provably wrong'));
    else if (r.writeBlocked) out.push(d('HOLD', 'the row is hidden or scraper-locked'));
    else if (renamed.has(r.id)) out.push(d('HOLD', 'already renamed once'));
    else if (holder.has(target)) out.push(d('HOLD', `/${target} is held by another row: merge first`));
    else if ((redirectOwner.get(target) ?? r.id) !== r.id) out.push(d('HOLD', `/${target} already redirects to another IPO`));
    else out.push(d('RENAME', `permanent redirect from /${r.slug}`));
  }
  // Two rows may want one free slug: neither takes it.
  const wanted = new Map<string, number>();
  for (const x of out) if (x.action === 'RENAME') wanted.set(x.newSlug, (wanted.get(x.newSlug) ?? 0) + 1);
  return out.map((x) => (x.action === 'RENAME' && wanted.get(x.newSlug)! > 1 ? { ...x, action: 'HOLD' as const, detail: `two rows want /${x.newSlug}` } : x));
}
