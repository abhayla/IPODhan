import { logger } from '../logger';
import type { FieldCell } from './field-cell';
import { chooseRuleSet, fieldGroupOf, SEED_RANK_RULES } from './rank-rules';
import { SOURCE_TYPES, type SourceType } from './source-row';
import { resolveWinners, type WinnerSourceRow } from './winner';

// W6b (designlog D13-D19): SHADOW compare of the winner engine against the value a door is about to
// write over. Log-only: it reads the candidate and the stored row the caller already holds, counts
// what the engine would decide per door, source and field, and never changes a write or throws.
//
// Limits of this stage (named so nobody reads more into the counters than they say):
//  - the only source rows are the candidate itself and the stored value (as LEGACY); the engine
//    sees no other source until ingest writes ipo_source_rows (W9);
//  - regulatory limits are not loaded here, so limit-based checks are skipped;
//  - the counters compare the engine with the STORED value, not with the final value the legacy
//    consolidation writes after the door.

export interface WinnerCompareInput {
  /** The row as it is stored now (camelCase column names), or null when the IPO is new / unread. */
  stored: Record<string, unknown> | null | undefined;
  segment?: 'MAINBOARD' | 'SME' | null;
  /** Listing exchange; stands in for the designated exchange until that is known (D27). */
  venue?: 'NSE' | 'BSE' | null;
  bookBuilt?: boolean;
  /** Why `stored` is null, when the caller knows; counted as its own skip reason. Absent = NO_STORED. */
  skipReason?: StoredSkipReason;
}

/** Why no stored row was available to compare against (each is its own counter, so a rate can be read). */
export type StoredSkipReason = 'TXN_BOUND' | 'NEW_IPO' | 'READ_FAILED';

export type CompareOutcome =
  | 'AGREE_STORED' // engine winner equals the stored value
  | 'FILLS_BLANK' // stored value is blank, engine takes the candidate
  | 'REPLACES_STORED' // candidate wins and differs from the stored value
  | 'KEEPS_STORED' // the stored value outranks the candidate
  | 'AWAITED' // stated values exist but none is usable
  | 'NO_CLAIM';

export interface CompareLine {
  field: string;
  outcome: CompareOutcome;
}

export type CompareSkip = StoredSkipReason | 'NO_STORED' | 'RULE_SET_UNKNOWN' | 'NO_COMPARABLE_FIELDS' | 'ENGINE_ERROR';

// The engine answers in the field-rules draft names; the database columns use the alias on the left.
const ALIASES: Record<string, string> = {
  price_range_min: 'price_min',
  price_range_max: 'price_max',
  initiation_of_refunds_date: 'refund_date',
  credit_of_shares_date: 'credit_date',
};
const toSnake = (name: string): string => {
  const snake = name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  return ALIASES[snake] ?? snake;
};

function sourceTypeOf(source: string | null | undefined): SourceType {
  const upper = String(source ?? '').trim().toUpperCase();
  return (SOURCE_TYPES as readonly string[]).includes(upper) ? (upper as SourceType) : 'LEGACY';
}

// Only plain strings and numbers are compared; a Date, object or array is left out rather than guessed at.
function plain(value: unknown): string | number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') return value;
  return null;
}

function same(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => {
    const s = String(v).trim();
    return s !== '' && Number.isFinite(Number(s)) ? String(Number(s)) : s.toLowerCase();
  };
  return norm(a) === norm(b);
}

const istToday = (now: Date): string => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** Pure: what the engine would decide for the fields this write claims. Never throws. */
export function compareWithWinner(
  fields: Record<string, unknown>,
  source: string | null | undefined,
  input: WinnerCompareInput,
  now: Date = new Date(),
): { lines: CompareLine[] } | { skipped: CompareSkip } {
  try {
    if (!input.stored) return { skipped: input.skipReason ?? 'NO_STORED' };
    const choice = chooseRuleSet({ board: input.segment ?? null, venue: input.venue ?? null });
    if (!choice.ok) return { skipped: 'RULE_SET_UNKNOWN' };

    const candidateCells: Record<string, FieldCell> = {};
    const storedCells: Record<string, FieldCell> = {};
    const storedValue = new Map<string, string | number | null>();
    for (const [name, raw] of Object.entries(fields)) {
      const field = toSnake(name);
      const value = plain(raw);
      if (value === null || fieldGroupOf(field) === null) continue;
      candidateCells[field] = { status: 'STATED', value, quote: null, page: null, pageLink: null };
      const old = plain(input.stored[name]);
      storedValue.set(field, old);
      if (old !== null) storedCells[field] = { status: 'STATED', value: old, quote: null, page: null, pageLink: null };
    }
    if (Object.keys(candidateCells).length === 0) return { skipped: 'NO_COMPARABLE_FIELDS' };

    const rows: WinnerSourceRow[] = [{ id: 'candidate', sourceType: sourceTypeOf(source), fields: candidateCells }];
    if (Object.keys(storedCells).length > 0) rows.push({ id: 'stored', sourceType: 'LEGACY', fields: storedCells });

    const result = resolveWinners({
      snapshot: SEED_RANK_RULES,
      ruleSet: choice.key,
      bookBuilt: input.bookBuilt,
      rows,
      rules: { segment: input.segment ?? null, limits: [], today: istToday(now) },
    });

    const lines: CompareLine[] = [];
    for (const w of result.winners) {
      if (!storedValue.has(w.field) && w.outcome === 'NO_CLAIM') continue;
      if (w.outcome === 'AWAITED') lines.push({ field: w.field, outcome: 'AWAITED' });
      else if (w.outcome === 'NO_CLAIM') lines.push({ field: w.field, outcome: 'NO_CLAIM' });
      else {
        const old = storedValue.get(w.field) ?? null;
        let outcome: CompareOutcome;
        if (w.sourceRowId === 'stored') outcome = 'KEEPS_STORED';
        else if (old === null) outcome = 'FILLS_BLANK';
        else outcome = same(w.value, old) ? 'AGREE_STORED' : 'REPLACES_STORED';
        lines.push({ field: w.field, outcome });
      }
    }
    return { lines };
  } catch {
    return { skipped: 'ENGINE_ERROR' };
  }
}

export interface WinnerCompareCounter {
  compares: number;
  skipped: Record<string, number>;
  /** `<field>:<outcome>` -> count */
  byFieldOutcome: Record<string, number>;
}

const SUMMARY_EVERY = 100;
const counters = new Map<string, WinnerCompareCounter>();

function summary(key: string, c: WinnerCompareCounter): void {
  const [door, source] = key.split('|');
  logger.info({ door, source, ...c }, '[write-gate winner shadow] engine vs stored counts (log only, nothing changed)');
}

/** Counts one compare under door|source. Never throws. */
export function shadowWinnerCompare(
  door: string,
  source: string | null | undefined,
  fields: Record<string, unknown>,
  input: WinnerCompareInput,
): void {
  try {
    const key = `${door}|${source && String(source).trim() ? source : '(none)'}`;
    const c = counters.get(key) ?? { compares: 0, skipped: {}, byFieldOutcome: {} };
    const out = compareWithWinner(fields, source, input);
    c.compares += 1;
    if ('skipped' in out) c.skipped[out.skipped] = (c.skipped[out.skipped] ?? 0) + 1;
    else for (const l of out.lines) c.byFieldOutcome[`${l.field}:${l.outcome}`] = (c.byFieldOutcome[`${l.field}:${l.outcome}`] ?? 0) + 1;
    counters.set(key, c);
    if (c.compares % SUMMARY_EVERY === 0) summary(key, c);
  } catch {
    // never affects a write
  }
}

export function getWinnerCompareCounters(): Record<string, WinnerCompareCounter> {
  return Object.fromEntries([...counters].map(([k, c]) => [k, { compares: c.compares, skipped: { ...c.skipped }, byFieldOutcome: { ...c.byFieldOutcome } }]));
}

export function resetWinnerCompareCounters(): void {
  counters.clear();
}

export function flushWinnerCompareCounters(): void {
  try {
    for (const [key, c] of counters) summary(key, c);
  } catch {
    // never affects a write
  }
  counters.clear();
}

/**
 * Builds the compare input from a stored `ipos` row. Venue is set only when exactly one exchange lists it.
 * A missing row still returns an input, so the compare is counted as a skip instead of vanishing from the
 * counters (W3). `skipReason` says why there is no row (W6e): a write bound to a caller transaction
 * (TXN_BOUND), an insert of a new IPO (NEW_IPO) or a failed read (READ_FAILED); without it the skip is NO_STORED.
 */
export function winnerCompareFromRow(row: Record<string, unknown> | null | undefined, skipReason?: StoredSkipReason): WinnerCompareInput {
  if (!row) return skipReason ? { stored: null, skipReason } : { stored: null };
  const segment = row.segment === 'MAINBOARD' || row.segment === 'SME' ? row.segment : null;
  const exchanges = Array.isArray(row.listingExchanges) ? row.listingExchanges.filter((x) => x === 'NSE' || x === 'BSE') : [];
  const venue = exchanges.length === 1 ? (exchanges[0] as 'NSE' | 'BSE') : null;
  return { stored: row, segment, venue, bookBuilt: row.issueType === 'BOOK_BUILDING' };
}
