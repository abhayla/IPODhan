// OD-255: does a later exchange record join the early row made from the list? One decision, read by the
// recorder and by the live join. Name uniqueness, never dates as the key.
import { daysBetweenIso, foldForScore, nameSimilarity } from './link-score';
import type { IdentityRules } from './rules';

export interface EarlyRow {
  id: string;
  name: string;
  segment?: string | null;
  openDate?: string | null;
  priceMin?: number | null;
  priceMax?: number | null;
  issueSize?: number | null;
}

// Words many Indian issuers share: a likeness made of these is not a likeness of two companies.
const SHARED_WORDS = new Set([
  'technologies', 'technology', 'industries', 'industry', 'india', 'indian', 'solutions', 'services', 'enterprises', 'enterprise',
  'infrastructure', 'projects', 'international', 'group', 'holdings', 'systems', 'engineering', 'global', 'ventures', 'exports',
]);

const ownWords = (name: string) => foldForScore(name).split(' ').filter((w) => !SHARED_WORDS.has(w)).join(' ');

/** Name similarity that also needs the words that tell two companies apart to agree. */
export function sameCompanySimilarity(a: string, b: string): number {
  const whole = nameSimilarity(a, b);
  const x = ownWords(a), y = ownWords(b);
  return x && y ? Math.min(whole, nameSimilarity(x, y)) : whole;
}

export type EarlyBind =
  | { verdict: 'BIND'; id: string; name: number; runnerUp: number }
  | { verdict: 'HOLD'; reason: 'NO_NAME_MATCH' | 'NOT_AHEAD' | 'SEGMENT' | 'OPEN_DATE_WINDOW' | 'BAND_CONTRADICTS' | 'SIZE_CONTRADICTS' };

const differs = (a: number | null | undefined, b: number | null | undefined, tolerance = 0) =>
  !!a && !!b && Math.abs(a - b) / b > tolerance;

export function decideEarlyBind(record: Omit<EarlyRow, 'id'>, rows: readonly EarlyRow[], r: IdentityRules): EarlyBind {
  const ranked = rows.map((row) => ({ row, name: sameCompanySimilarity(record.name, row.name) })).sort((a, b) => b.name - a.name);
  const best = ranked[0];
  if (!best || best.name < r['early.name_min']) return { verdict: 'HOLD', reason: 'NO_NAME_MATCH' };
  const runnerUp = ranked[1]?.name ?? 0;
  // A tolerance, so 0.8 vs 0.7 is read as exactly 0.1 ahead.
  if (best.name - runnerUp < r['early.name_lead'] - 1e-9) return { verdict: 'HOLD', reason: 'NOT_AHEAD' };
  const row = best.row;
  if (record.segment && row.segment && record.segment !== row.segment) return { verdict: 'HOLD', reason: 'SEGMENT' };
  const shift = daysBetweenIso(record.openDate, row.openDate);
  if (shift !== null && Math.abs(shift) > r['early.window_days']) return { verdict: 'HOLD', reason: 'OPEN_DATE_WINDOW' };
  if (differs(record.priceMin, row.priceMin) || differs(record.priceMax, row.priceMax)) return { verdict: 'HOLD', reason: 'BAND_CONTRADICTS' };
  if (differs(record.issueSize, row.issueSize, r['link.size_tolerance'])) return { verdict: 'HOLD', reason: 'SIZE_CONTRADICTS' };
  return { verdict: 'BIND', id: row.id, name: best.name, runnerUp };
}

export interface JoinRow extends EarlyRow {
  /** The row has no key yet from the exchange whose record is arriving. */
  early: boolean;
  /** The row has no exchange key at all. */
  unkeyed: boolean;
}

export type EarlyJoin =
  | { verdict: 'NONE' }
  | { verdict: 'BIND'; id: string }
  | { verdict: 'HOLD'; reason: string; ids: string[] };

/** Written into the reason of every early-page hold; the admin screen and the join read it back. */
export const EARLY_HOLD_MARK = ' may be the early page ';

/** What the admin said about a held record: it IS that page, and / or it is NOT these pages. */
export interface EarlyDecision { sameAs: string | null; notIds: readonly string[] }

const equalKnown = (a: unknown, b: unknown) => a != null && a !== '' && a === b;

/** OD-255 / OD-256: join the early row, hold for review, or leave the record to the ordinary path. */
export function decideEarlyJoin(record: Omit<EarlyRow, 'id'>, all: readonly JoinRow[], r: IdentityRules, decided?: EarlyDecision): EarlyJoin {
  // The person's answer outranks the name, band and date tests; a page no longer joinable is judged as usual.
  if (decided?.sameAs && all.some((row) => row.id === decided.sameAs)) return { verdict: 'BIND', id: decided.sameAs };
  const rows = decided ? all.filter((row) => !decided.notIds.includes(row.id)) : all;
  const ranked = rows
    .map((row) => ({ row, name: sameCompanySimilarity(record.name, row.name) }))
    .filter((c) => c.name >= r['early.name_min'])
    .sort((a, b) => b.name - a.name);
  const bestEarly = ranked.find((c) => c.row.early);
  if (!bestEarly) {
    // A renamed issuer: another name, yet the same segment, open date and price band. Held, never doubled.
    const twins = rows.filter((row) => row.unkeyed && equalKnown(record.segment, row.segment) && equalKnown(record.openDate, row.openDate)
      && equalKnown(record.priceMin, row.priceMin) && equalKnown(record.priceMax, row.priceMax));
    return twins.length ? { verdict: 'HOLD', reason: 'SAME_FACTS_OTHER_NAME', ids: twins.map((t) => t.id) } : { verdict: 'NONE' };
  }
  // A row that already carries this exchange's key is clearly the better name: the early row is another company.
  if (!ranked[0].row.early && ranked[0].name - bestEarly.name >= r['early.name_lead'] - 1e-9) return { verdict: 'NONE' };
  // The lead is measured over every row (OD-255), also one too unlike the record to be a candidate.
  const bind = decideEarlyBind(record, rows, r);
  if (bind.verdict === 'HOLD') return { verdict: 'HOLD', reason: bind.reason, ids: [bestEarly.row.id, ...ranked.filter((c) => c !== bestEarly).map((c) => c.row.id)] };
  return bind.id === bestEarly.row.id ? { verdict: 'BIND', id: bind.id } : { verdict: 'NONE' };
}
