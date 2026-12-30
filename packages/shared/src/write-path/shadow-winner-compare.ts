import { logger } from '../logger';
import { dbLimitsLoader, type LimitsLoader } from './field-rule-shadow';
import type { FieldCell } from './field-cell';
import type { AdminClaimDb } from './admin-claim';
import { chooseRuleSet, fieldGroupOf } from './rank-rules';
import { createDbRankRulesLoader } from './rank-rules/rank-rule-store';
import type { RankRulesLoader, RankRulesSnapshot } from './rank-rules/rank-rule-types';
import { SOURCE_TYPES, type SourceType } from './source-row';
import { resolveWinnersWithLoader, type WinnerSourceRow } from './winner';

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
  /**
   * Where the rank table is read from (write_path_rank_rules). Absent = the compare is skipped as
   * RANK_RULES_UNAVAILABLE; there is no seed fallback (signal-ownership R6).
   */
  rankRules?: RankRulesLoader;
  /** Where the field checks read the dated regulatory limits (field-rule-shadow.ts). */
  limits?: LimitsLoader;
}

const SNAPSHOT_TTL_MS = 60_000;
const loaders = new WeakMap<object, RankRulesLoader>();

/**
 * One cached loader per database handle. A good snapshot is reused for a minute so a live write never waits
 * on a read; a failure is cached for the same minute (and shared by calls in flight) so an outage does not
 * add one failing query per write. The cache holds a copy of the admin-editable table, refreshed every minute.
 */
export function cachedRankRulesLoader(db: AdminClaimDb, now: () => number = Date.now): RankRulesLoader {
  const known = loaders.get(db);
  if (known) return known;
  const inner = createDbRankRulesLoader(db);
  let held: { at: number; value: Promise<RankRulesSnapshot> } | null = null;
  const loader: RankRulesLoader = {
    load: () => {
      if (!held || now() - held.at >= SNAPSHOT_TTL_MS) held = { at: now(), value: inner.load() };
      return held.value;
    },
  };
  loaders.set(db, loader);
  return loader;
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

export type CompareSkip = StoredSkipReason | 'NO_STORED' | 'RULE_SET_UNKNOWN' | 'NO_COMPARABLE_FIELDS' | 'ENGINE_ERROR' | 'RANK_RULES_UNAVAILABLE';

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

/** What the engine would decide for the fields this write claims, ranked by the loaded table. Never throws. */
export async function compareWithWinner(
  fields: Record<string, unknown>,
  source: string | null | undefined,
  input: WinnerCompareInput,
  now: Date = new Date(),
): Promise<{ lines: CompareLine[] } | { skipped: CompareSkip; problem?: string }> {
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

    if (!input.rankRules) return { skipped: 'RANK_RULES_UNAVAILABLE', problem: 'no rank-rules loader supplied by the caller' };
    const outcome = await resolveWinnersWithLoader(input.rankRules, {
      ruleSet: choice.key,
      bookBuilt: input.bookBuilt,
      rows,
      rules: { segment: input.segment ?? null, limits: [], today: istToday(now) },
    });
    if (outcome.ok === false) return { skipped: 'RANK_RULES_UNAVAILABLE', problem: outcome.problem };
    const result = outcome.result;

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

// signal-ownership R6: an unusable rank table says why, on the first miss and every 100th after it.
function warnRankRulesUnavailable(door: string, source: string | null | undefined, problem: string | undefined, count: number): void {
  if (count !== 1 && count % SUMMARY_EVERY !== 0) return;
  logger.warn({ door, source, code: 'RANK_RULES_UNAVAILABLE', problem, count }, '[write-gate winner shadow] rank table unavailable; compare skipped (no seed fallback, write not affected)');
}

const pending = new Set<Promise<void>>();

/**
 * Waits for the compares still in flight (they are fire-and-forget at the door), at most `timeoutMs`, so the
 * exit summary counts them. Never throws, never waits longer than the bound.
 */
export async function awaitPendingWinnerCompares(timeoutMs = 3000): Promise<{ waited: number; timedOut: boolean }> {
  const waited = pending.size;
  if (waited === 0) return { waited, timedOut: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs); });
  const outcome = await Promise.race([Promise.allSettled([...pending]).then(() => 'done' as const), timeout]);
  if (timer) clearTimeout(timer);
  return { waited, timedOut: outcome === 'timeout' };
}

/** Counts one compare under door|source. Never throws. */
export function shadowWinnerCompare(
  door: string,
  source: string | null | undefined,
  fields: Record<string, unknown>,
  input: WinnerCompareInput,
): Promise<void> {
  const run = countWinnerCompare(door, source, fields, input);
  pending.add(run);
  void run.finally(() => pending.delete(run));
  return run;
}

async function countWinnerCompare(
  door: string,
  source: string | null | undefined,
  fields: Record<string, unknown>,
  input: WinnerCompareInput,
): Promise<void> {
  try {
    const key = `${door}|${source && String(source).trim() ? source : '(none)'}`;
    const out = await compareWithWinner(fields, source, input);
    const c = counters.get(key) ?? { compares: 0, skipped: {}, byFieldOutcome: {} };
    c.compares += 1;
    if ('skipped' in out) {
      c.skipped[out.skipped] = (c.skipped[out.skipped] ?? 0) + 1;
      if (out.skipped === 'RANK_RULES_UNAVAILABLE') warnRankRulesUnavailable(door, source, out.problem, c.skipped[out.skipped]);
    }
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
  pending.clear();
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
export function winnerCompareFromRow(row: Record<string, unknown> | null | undefined, skipReason?: StoredSkipReason, rankRulesDb?: AdminClaimDb): WinnerCompareInput {
  const rankRules = rankRulesDb ? cachedRankRulesLoader(rankRulesDb) : undefined;
  const limits = rankRulesDb ? dbLimitsLoader(rankRulesDb) : undefined;
  if (!row) return { stored: null, ...(skipReason ? { skipReason } : {}), ...(rankRules ? { rankRules } : {}), ...(limits ? { limits } : {}) };
  const segment = row.segment === 'MAINBOARD' || row.segment === 'SME' ? row.segment : null;
  const exchanges = Array.isArray(row.listingExchanges) ? row.listingExchanges.filter((x) => x === 'NSE' || x === 'BSE') : [];
  const venue = exchanges.length === 1 ? (exchanges[0] as 'NSE' | 'BSE') : null;
  return { stored: row, segment, venue, bookBuilt: row.issueType === 'BOOK_BUILDING', ...(rankRules ? { rankRules } : {}), ...(limits ? { limits } : {}) };
}

/** Total compares skipped because the rank table could not be loaded, across every door and source. */
export function countRankRulesUnavailable(): number {
  let total = 0;
  for (const c of counters.values()) total += c.skipped.RANK_RULES_UNAVAILABLE ?? 0;
  return total;
}
