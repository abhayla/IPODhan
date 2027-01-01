import { logger } from '../logger';
import { istDayIso } from '../utils/ist-day';
import { doorMode } from './door-enforcement';
import { shadowFieldRules } from './field-rule-shadow';
import type { WritePathIssue } from './error-codes';
import { checkDerivedCell, checkFieldCell, isDerivedField, type DerivedInput, type FieldCell } from './field-cell';
import { checkWebCell, currentFetchProvenance, isWebApiSource, type FetchProvenance } from './fetch-provenance';
import type { FieldRuleIssue } from './field-rules';
import { afterListingLockHits, type ListingLockHit } from './listing-lock';
import { firstSighting, isBlankClaim, newFieldsEnforced, newValueIssues } from './new-field-rules';
import { newFieldContext, type NewFieldContext } from './new-field-checks';
import { newFieldForDoorKey } from './new-field-registry';
import { flushWinnerCompareCounters, shadowWinnerCompare, type WinnerCompareInput } from './shadow-winner-compare';

// W7 (designlog D24, lock 1): the single gate every IPO write will pass through. In this
// LOG-ONLY stage it runs the W1 contract over a candidate write and counts what it would
// refuse per door and source. It never blocks, never changes a value and never throws.

export type GateIssueCode = WritePathIssue['code'] | 'GATE_SOURCE_MISSING';

export interface GateIssue {
  code: GateIssueCode;
  field?: string;
  message: string;
}

export interface FieldEvidence {
  quote?: string | null;
  page?: number | null;
  pageLink?: string | null;
  /** D48: web/API values carry the URL and the fetch time instead of quote + page. */
  sourceUrl?: string | null;
  fetchedAt?: Date | string | null;
  /** A value calculated from document figures: the quoted figures it came from, and the unit multiplier. */
  derivedFrom?: DerivedInput[];
  scale?: number;
}

export interface CandidateWrite {
  /** Which door the write came through, e.g. 'ipo-repository.update'. */
  door: string;
  /** Which source claims the values (NSE, BSE, DRHP ...) or the writer name. */
  source: string | null | undefined;
  ipoId?: string | null;
  /** Column -> value, exactly as the door is about to save it. Read only. */
  fields: Record<string, unknown>;
  /** Only these columns are checked (the ones this write claims). Omitted = every column. */
  onlyFields?: readonly string[];
  /** Columns that are context, not claims. Skipped. */
  skipFields?: readonly string[];
  /** The columns the write stores, when the door leaves some out. Only these are checked; the winner compare still sees all. */
  writtenFields?: readonly string[];
  /** D48: URL and fetch time for every web/API column of this write. Falls back to the surrounding `withFetchProvenance` scope. */
  provenance?: FetchProvenance;
  /** Per-column quote and page, when the door has them. */
  evidence?: Record<string, FieldEvidence | undefined>;
  /** W6c: the source the winner engine should treat the claim as, when the door's own `source` is coarser (a filing door writes DRHP for every document type). */
  winnerSource?: string | null;
  /** W6c: true when an outer door already compares this same write, so the inner door must not count it a second time. */
  skipWinnerCompare?: boolean;
  /** W6b: when the door holds the stored row, the winner engine is compared with it (log only). */
  winnerCompare?: WinnerCompareInput;
}

export interface GateVerdict {
  wouldRefuse: boolean;
  issues: GateIssue[];
  /** New page fields (spec 1a): contract and write-check findings. Never part of `wouldRefuse`. */
  contractIssues?: FieldRuleIssue[];
  /** Columns behind the REJECT contract findings; refused only under the new-field switch (D56). */
  newFieldBad?: string[];
  /** D20: claims a lock after listing would refuse. Logged only; never part of `wouldRefuse`. */
  lockHits?: ListingLockHit[];
}

// Bookkeeping columns the database or the writer sets itself; they carry no source claim.
const BOOKKEEPING_FIELDS: ReadonlySet<string> = new Set(['id', 'updatedAt', 'createdAt', 'lastScrapedAt']);

// The rating is computed from stored columns (rating-service), so it is nobody's claim; its inputs carry the sources.
// Only the computing door is exempt: any other source writing a rating still needs its own claim.
const RATING_SOURCE = 'updateRating';
const RATING_FIELDS: ReadonlySet<string> = new Set(['rating', 'ratingRationale']);

function cellFor(field: string, value: unknown, evidence: FieldEvidence | undefined): FieldCell {
  if (value === null) return { status: 'NOT_FOUND' };
  // D55: a new list field is quoted item by item.
  if (newFieldForDoorKey(field)?.shape === 'list' && Array.isArray(value) && value.some((i) => (i as { quote?: unknown } | null)?.quote)) {
    return { status: 'STATED', items: value as Record<string, unknown>[] };
  }
  return {
    status: 'STATED',
    value,
    quote: evidence?.quote ?? null,
    page: evidence?.page ?? null,
    pageLink: evidence?.pageLink ?? null,
  };
}

// Only the columns this write claims; a door without the stored row is not judged.
function lockHitsOf(candidate: CandidateWrite): ListingLockHit[] {
  const claimed = Object.fromEntries(
    Object.entries(candidate.fields).filter(([f]) => (!candidate.onlyFields || candidate.onlyFields.includes(f)) && !candidate.skipFields?.includes(f)),
  );
  try {
    return afterListingLockHits({ source: candidate.source, fields: claimed, stored: candidate.winnerCompare?.stored, today: istDayIso() });
  } catch (error) {
    // Log-only: a failure here must not lose the verdict an enforced door refuses on.
    warnGateError(candidate.door, error);
    return [];
  }
}

/** Pure: runs the W1 contract over one candidate write. Does not log, count or mutate. */
export function evaluateWrite(candidate: CandidateWrite): GateVerdict {
  const issues: GateIssue[] = [];
  const contractIssues: FieldRuleIssue[] = [];
  const newFieldBad: string[] = [];
  // Facts this write states win; the stored row fills what it does not state.
  const stated = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null));
  const context: NewFieldContext = { ...stated(newFieldContext(candidate.winnerCompare?.stored ?? {}) as Record<string, unknown>), ...stated(newFieldContext(candidate.fields) as Record<string, unknown>) };
  context.sourceType = (candidate.winnerSource ?? candidate.source ?? null) as NewFieldContext['sourceType'];
  context.segment ??= candidate.winnerCompare?.segment ?? null;
  if (!candidate.source || !String(candidate.source).trim()) {
    issues.push({ code: 'GATE_SOURCE_MISSING', message: 'write names no source' });
  }
  const provenance = candidate.provenance ?? currentFetchProvenance();
  const webApi = isWebApiSource(provenance?.readFrom ?? candidate.source);
  for (const [field, value] of Object.entries(candidate.fields)) {
    if (value === undefined || BOOKKEEPING_FIELDS.has(field)) continue;
    if (candidate.source === RATING_SOURCE && RATING_FIELDS.has(field)) continue;
    if (candidate.onlyFields && !candidate.onlyFields.includes(field)) continue;
    if (candidate.skipFields?.includes(field)) continue;
    if (candidate.writtenFields && !candidate.writtenFields.includes(field)) continue;
    const spec = value === null ? null : newFieldForDoorKey(field);
    if (spec && !isBlankClaim(value)) {
      // A FLAG is counted and logged like a REJECT, and never refused.
      const found = newValueIssues(spec, value, context, istDayIso());
      contractIssues.push(...found);
      if (found.some((i) => i.severity === 'REJECT')) newFieldBad.push(field);
    }
    const evidence = candidate.evidence?.[field];
    // D48: a web/API value (a non-null claim) is judged on URL + fetch time, not quote + page.
    const issue = webApi && value !== null
      ? checkWebCell(field, value, evidence?.quote, { sourceUrl: evidence?.sourceUrl ?? provenance?.sourceUrl, fetchedAt: evidence?.fetchedAt ?? provenance?.fetchedAt })
      : value !== null && evidence?.derivedFrom && isDerivedField(field)
        ? checkDerivedCell(field, value, evidence.derivedFrom, evidence.scale)
        : checkFieldCell(spec?.key ?? field, cellFor(field, value, evidence));
    if (issue) issues.push(issue);
  }
  const lockHits = lockHitsOf(candidate);
  return { wouldRefuse: issues.length > 0, issues, ...(contractIssues.length ? { contractIssues } : {}), ...(newFieldBad.length ? { newFieldBad } : {}), ...(lockHits.length ? { lockHits } : {}) };
}

export interface ShadowCounter {
  writes: number;
  wouldRefuse: number;
  byCode: Record<string, number>;
  /** New-field contract findings by code, kept apart so door enforce readiness is unchanged. */
  contractByCode?: Record<string, number>;
  /** The same findings as `field:code`, so each field can be judged before it is enforced. */
  contractByField?: Record<string, number>;
}

function countContract(counter: ShadowCounter, field: string, code: string): void {
  counter.contractByCode ??= {};
  counter.contractByCode[code] = (counter.contractByCode[code] ?? 0) + 1;
  counter.contractByField ??= {};
  counter.contractByField[`${field}:${code}`] = (counter.contractByField[`${field}:${code}`] ?? 0) + 1;
}

const SUMMARY_EVERY = 100;
const counters = new Map<string, ShadowCounter>();

function counterKey(door: string, source: string | null | undefined): string {
  return `${door}|${source && String(source).trim() ? source : '(none)'}`;
}

function summaryLine(key: string, counter: ShadowCounter): void {
  const [door, source] = key.split('|');
  logger.info({ door, source, ...counter }, '[write-gate shadow] would-refuse counts (log only, nothing blocked)');
}

// The counts alone cannot say whether a refusal is right, so each one is listed by IPO, field and check.
// No values: a refused value is read from the stored row or the source when it is judged.
const MAX_LISTED_REFUSALS = 1000;
const FIELDS_PER_LINE = 15;
const listedRefusals = new Set<string>();
let listingCapped = false;

function listRefusals(candidate: CandidateWrite, issues: readonly GateIssue[]): void {
  const ipoId = candidate.ipoId ?? null;
  const company = ipoId === null && typeof candidate.fields.companyName === 'string' ? candidate.fields.companyName : null;
  const refused: { field: string | null; check: GateIssueCode }[] = [];
  for (const issue of issues) {
    const field = issue.field ?? null;
    const key = `${candidate.door}|${candidate.source}|${ipoId ?? company}|${field}|${issue.code}`;
    if (listedRefusals.has(key)) continue;
    if (listedRefusals.size >= MAX_LISTED_REFUSALS) {
      if (!listingCapped) logger.info({ listed: MAX_LISTED_REFUSALS }, '[write-gate shadow] more refusals not listed (counts stay complete)');
      listingCapped = true;
      break;
    }
    listedRefusals.add(key);
    refused.push({ field, check: issue.code });
  }
  // The log reading cuts a line at 1500 characters, so a wide write is listed over several lines.
  for (let i = 0; i < refused.length; i += FIELDS_PER_LINE) {
    logger.info({ door: candidate.door, source: candidate.source ?? null, ipoId, company, refused: refused.slice(i, i + FIELDS_PER_LINE) }, '[write-gate shadow] would refuse (log only, nothing blocked)');
  }
}

// Same cap and once-per-process rule as the refusals, so a repeating job cannot flood the log.
const listedLockHits = new Set<string>();
let lockListingCapped = false;

function listLockHits(candidate: CandidateWrite, hits: readonly ListingLockHit[]): void {
  const storedId = candidate.winnerCompare?.stored?.id;
  const ipoId = candidate.ipoId ?? (typeof storedId === 'string' ? storedId : null);
  const locked = hits.filter((h) => {
    const key = `${candidate.door}|${candidate.source}|${ipoId}|${h.field}|${h.kind}`;
    if (listedLockHits.has(key)) return false;
    if (listedLockHits.size >= MAX_LISTED_REFUSALS) {
      if (!lockListingCapped) logger.info({ listed: MAX_LISTED_REFUSALS }, '[write-gate shadow] more after-listing lock hits not listed');
      lockListingCapped = true;
      return false;
    }
    listedLockHits.add(key);
    return true;
  });
  if (locked.length) logger.info({ door: candidate.door, source: candidate.source ?? null, ipoId, locked }, '[write-gate shadow] after-listing lock would refuse (log only, nothing blocked)');
}

let gateErrors = 0;

function warnGateError(door: string | undefined, error: unknown): void {
  gateErrors += 1;
  // First error and every 100th after it, so a broken gate is visible without flooding the log.
  if (gateErrors !== 1 && gateErrors % SUMMARY_EVERY !== 0) return;
  try {
    logger.warn(
      { door, gateErrors, error: error instanceof Error ? error.message : String(error) },
      '[write-gate shadow] gate caught an internal error (write not affected, counts may be incomplete)'
    );
  } catch {
    // logging must not throw into a write either
  }
}

export function getShadowGateErrorCount(): number {
  return gateErrors;
}

/**
 * Log-only call placed at a door. Never throws, never changes the candidate, never blocks.
 * Counts are kept per door and source; a summary line is logged every 100 writes per key
 * and on `flushShadowCounters()`.
 */
export function shadowGate(candidate: CandidateWrite): GateVerdict | null {
  try {
    const verdict = evaluateWrite(candidate);
    const key = counterKey(candidate.door, candidate.source);
    const counter = counters.get(key) ?? { writes: 0, wouldRefuse: 0, byCode: {} };
    counter.writes += 1;
    if (verdict.wouldRefuse) {
      counter.wouldRefuse += 1;
      for (const issue of verdict.issues) counter.byCode[issue.code] = (counter.byCode[issue.code] ?? 0) + 1;
      listRefusals(candidate, verdict.issues);
    }
    for (const issue of verdict.contractIssues ?? []) countContract(counter, issue.field, issue.code);
    // Listed by IPO and field, so the count can be resolved to identities before enforcing.
    if (verdict.lockHits) listLockHits(candidate, verdict.lockHits);
    // Its own catch: a rule that throws must not turn this verdict into null (an enforced door would write).
    try {
      shadowFieldRules(candidate);
    } catch (error) {
      logger.warn({ door: candidate.door, ipoId: candidate.ipoId, error: error instanceof Error ? error.message : String(error) }, '[field-check shadow] check failed to run (write not affected)');
    }
    counters.set(key, counter);
    if (counter.writes % SUMMARY_EVERY === 0) summaryLine(key, counter);
    if (candidate.winnerCompare && !candidate.skipWinnerCompare) {
      const claimed = Object.fromEntries(
        Object.entries(candidate.fields).filter(([f]) => (!candidate.onlyFields || candidate.onlyFields.includes(f)) && !candidate.skipFields?.includes(f)),
      );
      void shadowWinnerCompare(candidate.door, candidate.winnerSource ?? candidate.source, claimed, candidate.winnerCompare);
    }
    return verdict;
  } catch (error) {
    // The gate must never affect a write, but a gate that fails silently counts nothing: say so.
    warnGateError(candidate?.door, error);
    return null;
  }
}

/** Thrown by a door that is in `enforce` when the gate refuses its write. Nothing was written. */
export class WriteGateRefusedError extends Error {
  constructor(
    readonly door: string,
    readonly source: string | null | undefined,
    readonly issues: GateIssue[]
  ) {
    super(`write gate refused ${door} write from ${source ?? '(none)'}: ${issues.map((i) => `${i.field ?? '-'}:${i.code}`).join(', ')}`);
    this.name = 'WriteGateRefusedError';
  }
}

type GateEnv = Record<string, string | undefined>;

/**
 * D50: the call a door makes before it writes. It always counts like `shadowGate`; when the door's
 * group is in `enforce` (see door-enforcement.ts) and the gate would refuse, `refused` is true and the
 * door MUST NOT write, so the stored value stays. A gate that fails internally lets the write through
 * (counted and warned), the same fail-open the shadow stage has; only a clean refusal blocks.
 */
export function gateWrite(candidate: CandidateWrite, env: GateEnv = process.env): { refused: boolean; issues: GateIssue[]; newFieldRefused?: string[] } {
  const verdict = shadowGate(candidate);
  const findings = verdict?.contractIssues?.map((i) => `${i.field}:${i.code}`);
  if (findings && firstSighting(`gateWrite|${candidate.door}|${candidate.ipoId}|${findings.join()}|${newFieldsEnforced(env)}`)) {
    const bad = verdict?.newFieldBad ?? [];
    logger.warn(
      { door: candidate.door, source: candidate.source, ipoId: candidate.ipoId, fields: bad, findings, refused: bad.length > 0 && newFieldsEnforced(env) },
      bad.length > 0 ? '[new-field gate] value fails its check' : '[new-field gate] value kept, listed for review'
    );
  }
  // New page fields have their own switch (D56): a bad one is left out, the rest of the write stands.
  const extra = verdict?.newFieldBad && newFieldsEnforced(env) ? { newFieldRefused: verdict.newFieldBad } : {};
  if (!verdict || !verdict.wouldRefuse || doorMode(candidate.door, env) !== 'enforce') return { refused: false, issues: [], ...extra };
  try {
    logger.warn(
      { door: candidate.door, source: candidate.source, ipoId: candidate.ipoId, codes: verdict.issues.map((i) => i.code), fields: verdict.issues.map((i) => i.field) },
      '[write-gate enforce] write refused, stored value kept'
    );
  } catch {
    // logging must not turn a refusal into a write
  }
  return { refused: true, issues: verdict.issues, ...extra };
}

/** New page fields checked outside a column write (new-field-gate.ts): counted only, per door and source. */
export function countContractCheck(door: string, source: string | null | undefined, found: readonly { field: string; code: string }[]): void {
  const key = counterKey(door, source);
  const counter = counters.get(key) ?? { writes: 0, wouldRefuse: 0, byCode: {} };
  counter.writes += 1;
  for (const { field, code } of found) countContract(counter, field, code);
  counters.set(key, counter);
  if (counter.writes % SUMMARY_EVERY === 0) summaryLine(key, counter);
}

export function getShadowCounters(): Record<string, ShadowCounter> {
  return Object.fromEntries(
    [...counters.entries()].map(([key, c]) => [key, { writes: c.writes, wouldRefuse: c.wouldRefuse, byCode: { ...c.byCode }, ...(c.contractByCode ? { contractByCode: { ...c.contractByCode } } : {}), ...(c.contractByField ? { contractByField: { ...c.contractByField } } : {}) }])
  );
}

export function resetShadowCounters(): void {
  counters.clear();
  listedRefusals.clear();
  listingCapped = false;
  gateErrors = 0;
}

/** Logs one summary line per door/source and resets the counters. */
export function flushShadowCounters(): void {
  try {
    for (const [key, counter] of counters) summaryLine(key, counter);
    flushWinnerCompareCounters();
    if (gateErrors > 0) logger.warn({ gateErrors }, '[write-gate shadow] gate internal errors this run');
  } catch (error) {
    warnGateError('flush', error);
  }
  counters.clear();
  gateErrors = 0;
}
