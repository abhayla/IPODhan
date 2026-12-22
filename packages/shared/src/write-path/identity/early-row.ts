// OD-255 (CONDITIONAL, recorder only): would a later exchange record bind to the early row made from the list?
// Name uniqueness, never dates as the key. Nothing here creates or binds a row.
import { daysBetweenIso, nameSimilarity } from './link-score';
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

export type EarlyBind =
  | { verdict: 'BIND'; id: string; name: number; runnerUp: number }
  | { verdict: 'HOLD'; reason: 'NO_NAME_MATCH' | 'NOT_AHEAD' | 'SEGMENT' | 'OPEN_DATE_WINDOW' | 'BAND_CONTRADICTS' | 'SIZE_CONTRADICTS' };

const differs = (a: number | null | undefined, b: number | null | undefined, tolerance = 0) =>
  !!a && !!b && Math.abs(a - b) / b > tolerance;

export function decideEarlyBind(record: Omit<EarlyRow, 'id'>, rows: readonly EarlyRow[], r: IdentityRules): EarlyBind {
  const ranked = rows.map((row) => ({ row, name: nameSimilarity(record.name, row.name) })).sort((a, b) => b.name - a.name);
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
