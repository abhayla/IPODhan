import { sql } from 'drizzle-orm';
import { logger } from '../logger';
import { istDayIso } from '../utils/ist-day';
import { validateFieldRules, type FieldRuleIssue, type IpoFieldInput } from './field-rules';
import type { AdminClaimDb } from './admin-claim';
import type { RegulatoryLimitRow } from './regulatory-limits';
import type { WinnerCompareInput } from './shadow-winner-compare';

// Requirement 4.3 (row E-W3-field-checks): every door's write is judged by `validateFieldRules` with
// the dated limits, on the stored row plus the write. LOG ONLY: no verdict, value or write changes.

export type LimitsLoader = () => Promise<readonly RegulatoryLimitRow[]>;

const LIMITS_TTL_MS = 10 * 60_000;
const MAX_LISTED = 1000;

let held: { at: number; rows: readonly RegulatoryLimitRow[] } | null = null;
let lastLoader: LimitsLoader | null = null;
let reading: Promise<readonly RegulatoryLimitRow[] | null> | null = null;
const pending = new Set<Promise<void>>();
const listed = new Set<string>();
let warnedNoLimits = false;
let warnedFull = false;

const readers = new WeakMap<object, LimitsLoader>();

/** The limits reader for one database handle, read the way the rank rules are (rank-rule-store.ts). */
export function dbLimitsLoader(db: AdminClaimDb): LimitsLoader {
  let reader = readers.get(db);
  if (!reader) {
    reader = async () => {
      const result = (await db.execute(sql`SELECT rule_key AS "ruleKey", segment, value, effective_from::text AS "effectiveFrom", effective_to::text AS "effectiveTo", verified, source FROM regulatory_limits`)) as { rows?: RegulatoryLimitRow[] } | RegulatoryLimitRow[];
      return Array.isArray(result) ? result : (result.rows ?? []);
    };
    readers.set(db, reader);
  }
  return reader;
}

// Only the columns a rule reads, keyed by the field name the rule reports.
const COLUMN_BY_FIELD: Readonly<Record<string, string>> = {
  open_date: 'openDate', close_date: 'closeDate', allotment_date: 'allotmentDate',
  refund_date: 'initiationOfRefundsDate', listing_date: 'listingDate',
  price_min: 'priceRangeMin', price_max: 'priceRangeMax', final_price: 'finalPrice', face_value: 'faceValue',
  lot_size: 'lotSize', issue_type: 'issueType', issue_size: 'issueSize', ofs_issue: 'ofsIssue',
  listing_price: 'listingPriceHistorical', status: 'status',
};
const BAND = ['priceRangeMin', 'priceRangeMax'];
// A rule across two values names whichever of them this write states.
const COLUMNS_BY_CODE: Readonly<Record<string, readonly string[]>> = {
  CLOSE_BEFORE_OPEN: ['openDate', 'closeDate'],
  OPEN_PERIOD_TOO_SHORT: ['openDate', 'closeDate'],
  ALLOTMENT_BEFORE_CLOSE: ['closeDate', 'allotmentDate'],
  REFUND_BEFORE_ALLOTMENT: ['allotmentDate', 'initiationOfRefundsDate'],
  LISTING_BEFORE_CLOSE: ['closeDate', 'listingDate'],
  PRICE_BAND_HALF: BAND,
  BAND_MAX_BELOW_MIN: BAND,
  BAND_CAP_OVER_120PCT: BAND,
  BAND_CAP_UNDER_105PCT: BAND,
  ISSUE_TYPE_PRICE_MISMATCH: [...BAND, 'issueType'],
  FACE_VALUE_ABOVE_PRICE: ['faceValue', ...BAND, 'finalPrice'],
  LOT_X_PRICE_OUT_OF_RANGE: ['lotSize', 'priceRangeMax', 'finalPrice'],
  SME_APPLICATION_TOO_SMALL: ['lotSize', 'priceRangeMax', 'finalPrice'],
  SIZE_PARTS_NOT_SUM: ['issueSize', 'freshIssue', 'ofsIssue'],
  SME_OFS_ABOVE_20PCT: ['issueSize', 'ofsIssue'],
  LISTING_PRICE_IMPLAUSIBLE: ['listingPriceHistorical', 'priceRangeMax', 'finalPrice'],
};
// Findings a right value can raise (a holiday, an unstated issue type) or that name no written value.
const NOT_A_FAULT: ReadonlySet<string> = new Set(['SEGMENT_UNKNOWN', 'LISTING_NOT_TN', 'ALLOTMENT_NOT_TN', 'REFUND_NOT_TN', 'CREDIT_NOT_TN', 'OPEN_PERIOD_TOO_LONG', 'FIXED_PRICE_NOT_STATED', 'STATUS_LISTED_NO_PRICE']);
// The bid period, lot and price rules are public-issue rules: an OFS, rights or NCD record is not judged.
const JUDGED_OFFERINGS: ReadonlySet<string> = new Set(['IPO', 'FPO']);

export interface FieldRuleCandidate {
  door: string;
  source: string | null | undefined;
  ipoId?: string | null;
  fields: Record<string, unknown>;
  onlyFields?: readonly string[];
  skipFields?: readonly string[];
  winnerCompare?: WinnerCompareInput;
}

const day = (v: unknown): string | null =>
  v instanceof Date ? (Number.isNaN(v.getTime()) ? null : istDayIso(v)) : typeof v === 'string' && v.trim() ? v : null;
const amount = (v: unknown): number | null => {
  const n = v === null || v === undefined || v === '' ? Number.NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};

interface Judged {
  input: IpoFieldInput;
  segment: 'MAINBOARD' | 'SME' | null;
  written: ReadonlySet<string>;
  /** Written columns that only restate the stored value (a merge may have kept it over this source). */
  unchanged: ReadonlySet<string>;
  storedId: string | null;
}

const comparable = (v: unknown): string => {
  const text = day(v) ?? String(v ?? '');
  const n = amount(text);
  return n === null ? text : String(n);
};

// Null = nothing to judge: no rule column written, not a public issue, or the stored row was not read
// (half a row would look like a fault; the door that holds the row judges it).
function judgedRow(c: FieldRuleCandidate): Judged | null {
  const written = Object.fromEntries(
    Object.entries(c.fields).filter(([k, v]) => v !== undefined && v !== null && v !== '' && (!c.onlyFields || c.onlyFields.includes(k)) && !c.skipFields?.includes(k)),
  );
  const columns = new Set(Object.keys(written));
  if (![...columns].some((k) => Object.values(COLUMN_BY_FIELD).includes(k) || k === 'freshIssue')) return null;
  const isNew = c.winnerCompare?.skipReason === 'NEW_IPO' || c.door.endsWith(':create') || c.door.endsWith('-create');
  const stored = c.winnerCompare?.stored ?? (isNew ? {} : null);
  if (!stored) return null;
  if (!JUDGED_OFFERINGS.has(String(stored.offeringType ?? c.fields.offeringType ?? 'IPO'))) return null;
  const row: Record<string, unknown> = { ...stored, ...written };
  const board = stored.segment ?? c.fields.segment ?? c.winnerCompare?.segment;
  return {
    written: columns,
    unchanged: new Set(Object.keys(written).filter((k) => stored[k] !== undefined && stored[k] !== null && comparable(stored[k]) === comparable(written[k]))),
    storedId: typeof stored.id === 'string' ? stored.id : null,
    segment: board === 'MAINBOARD' || board === 'SME' ? board : null,
    input: {
      openDate: day(row.openDate),
      closeDate: day(row.closeDate),
      allotmentDate: day(row.allotmentDate),
      refundDate: day(row.initiationOfRefundsDate),
      listingDate: day(row.listingDate),
      priceMin: amount(row.priceRangeMin),
      priceMax: amount(row.priceRangeMax),
      finalPrice: amount(row.finalPrice),
      faceValue: amount(row.faceValue),
      lotSize: amount(row.lotSize),
      issueType: (row.issueType as IpoFieldInput['issueType']) ?? null,
      issueSizeInr: amount(row.issueSize),
      freshIssueInr: amount(row.freshIssue),
      ofsIssueInr: amount(row.ofsIssue),
      listingPrice: amount(row.listingPriceHistorical),
      status: (row.status as IpoFieldInput['status']) ?? null,
    },
  };
}

const writtenColumns = (issue: FieldRuleIssue, written: ReadonlySet<string>): string[] =>
  (COLUMNS_BY_CODE[issue.code] ?? [COLUMN_BY_FIELD[issue.field]]).filter((column): column is string => column !== undefined && written.has(column));

function listFull(): void {
  if (warnedFull) return;
  warnedFull = true;
  logger.warn({ limit: MAX_LISTED }, '[field-check shadow] line limit reached; further findings in this process are NOT listed');
}

function judge(c: FieldRuleCandidate, judged: Judged, limits: readonly RegulatoryLimitRow[] | null): void {
  const found = validateFieldRules(judged.input, { segment: judged.segment, limits: limits ?? [], today: istDayIso() });
  const ipoId = c.ipoId ?? judged.storedId;
  const company = !ipoId && typeof c.fields.companyName === 'string' ? c.fields.companyName : null;
  const { door } = c;
  for (const issue of found) {
    const columns = writtenColumns(issue, judged.written);
    if (NOT_A_FAULT.has(issue.code) || columns.length === 0) continue;
    // Nothing new is claimed: the fault is the stored value's, so this write's source is not named.
    const storedValueUnchanged = columns.every((column) => judged.unchanged.has(column));
    const source = storedValueUnchanged ? null : (c.source ?? null);
    const key = `${storedValueUnchanged ? '(stored)' : c.source}|${ipoId ?? company}|${issue.field}|${issue.code}`;
    if (listed.has(key)) continue;
    if (listed.size >= MAX_LISTED) {
      listFull();
      continue;
    }
    listed.add(key);
    logger.info(
      { door, source, ipoId, company, field: issue.field, code: issue.code, severity: issue.severity, detail: issue.message, limitsRead: limits !== null, ...(storedValueUnchanged ? { storedValueUnchanged } : {}) },
      '[field-check shadow] value fails its check (log only, nothing blocked)',
    );
  }
}

function noLimits(reason: string): null {
  if (!warnedNoLimits) {
    warnedNoLimits = true;
    logger.warn({ reason }, '[field-check shadow] regulatory limits not read; the limit rules were NOT checked');
  }
  return null;
}

async function readLimits(loader: LimitsLoader): Promise<readonly RegulatoryLimitRow[] | null> {
  try {
    const rows = await loader();
    if (rows.length === 0) return noLimits('the regulatory_limits table returned no rows');
    held = { at: Date.now(), rows };
    return rows;
  } catch (error) {
    // Rows read earlier are still the law; only a process that never read them goes without.
    const reason = error instanceof Error ? error.message : String(error);
    return held?.rows ?? noLimits(reason);
  } finally {
    reading = null;
  }
}

/** Never throws into the caller's write. Judges at once when the limits are held, else after one read. */
export function shadowFieldRules(candidate: FieldRuleCandidate): void {
  const loader = candidate.winnerCompare?.limits ?? lastLoader;
  if (candidate.winnerCompare?.limits) lastLoader = candidate.winnerCompare.limits;
  const judged = judgedRow(candidate);
  if (!judged) return;
  if (held && Date.now() - held.at < LIMITS_TTL_MS) return judge(candidate, judged, held.rows);
  if (!loader) return judge(candidate, judged, held?.rows ?? noLimits('no door has handed over a database yet'));
  reading ??= readLimits(loader);
  const task: Promise<void> = reading
    .then((rows) => judge(candidate, judged, rows))
    .catch((error) => {
      const { door, ipoId } = candidate;
      logger.warn({ door, ipoId, error: error instanceof Error ? error.message : String(error) }, '[field-check shadow] check failed to run (write not affected)');
    })
    .finally(() => pending.delete(task));
  pending.add(task);
}

/** Waits for checks still reading the limits. */
export async function flushFieldRuleShadow(): Promise<void> {
  await Promise.all([...pending]);
}

export function resetFieldRuleShadow(): void {
  held = null;
  lastLoader = null;
  reading = null;
  warnedNoLimits = false;
  warnedFull = false;
  pending.clear();
  listed.clear();
}
