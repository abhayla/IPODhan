// Every source's own answer, the losing one too, in ipo_source_rows (write-path spec S2, D4, D34).
// Nothing here is shown on a page or picks a winner. A failed save is logged and never stops the caller.
import { sql } from 'drizzle-orm';
import {
  checkSourceCells, dbLimitsLoader, refusedCell, rejects, saveSourceRow, validateFieldRules, NEW_FIELDS,
  type AdminClaimDb, type FieldCell, type FieldRuleContext, type IpoFieldInput, type SourceRowInput,
} from '@ipodhan/shared/write-path';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { logger } from '../utils/logger.js';

type Check = 'positive' | 'percent' | 'date' | 'list' | 'by-year';

interface TrackedField {
  /** Stored column name; also the field plan's name. */
  key: string;
  check: Check;
  /** Rupees or a count in every web read. */
  money?: boolean;
}

/** A new field is one line here. */
export const TRACKED_FIELDS: readonly TrackedField[] = [
  { key: 'price_range_min', check: 'positive' },
  { key: 'price_range_max', check: 'positive' },
  { key: 'lot_size', check: 'positive' },
  { key: 'open_date', check: 'date' },
  { key: 'close_date', check: 'date' },
  { key: 'issue_size', check: 'positive', money: true },
  { key: 'issue_size_shares', check: 'positive' },
  { key: 'lead_managers', check: 'list' },
  { key: 'pe_at_floor', check: 'positive' },
  { key: 'pe_at_cap', check: 'positive' },
  { key: 'pat', check: 'by-year', money: true },
  { key: 'promoter_holding_pre_issue', check: 'percent' },
  { key: 'initiation_of_refunds_date', check: 'date' },
  { key: 'retail_shares_offered', check: 'positive' },
];

// One row per source and IPO for web reads, so every reader of a source lands on the same row.
const WEB_LINKS = {
  NSE: 'https://www.nseindia.com/market-data/all-upcoming-issues-ipo',
  BSE: 'https://www.bseindia.com/publicissue.html',
  CHITTORGARH: 'https://www.chittorgarh.com/',
} as const;
export type WebSource = keyof typeof WEB_LINKS;

const present = (v: unknown): boolean =>
  v !== null && v !== undefined && !(typeof v === 'string' && !v.trim()) && !(Array.isArray(v) && v.length === 0);

// The written forms the shared date parser reads (D36 rule 4), with nothing before or after.
const WHOLE_DATE = new RegExp(
  '^(?:\\d{4}-\\d{2}-\\d{2}(?:[T ]\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?)?' +
  '|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{4}' +
  '|\\d{1,2}(?:st|nd|rd|th)?[\\s\\-/.]*[a-z]{3,9}\\.?[\\s\\-/.,]*\\d{4}' +
  '|[a-z]{3,9}\\.?\\s*\\d{1,2}(?:st|nd|rd|th)?,?\\s*\\d{4})$', 'i');

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(String(v).replace(/,/g, '')));

function passes(check: Check, v: unknown): boolean {
  switch (check) {
    case 'positive': return Number.isFinite(num(v)) && num(v) > 0;
    case 'percent': return Number.isFinite(num(v)) && num(v) >= 0 && num(v) <= 100;
    // The whole value is the date: trailing text is not a date. Whether it is a real day is the rules' check.
    case 'date': return v instanceof Date ? !Number.isNaN(v.getTime()) : WHOLE_DATE.test(String(v).trim());
    case 'list': return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim() !== '');
    case 'by-year': return typeof v === 'object' && Object.values(v as object).every((x) => Number.isFinite(num(x)));
  }
}

export function answerCell(key: string, value: unknown, extra: Partial<FieldCell> = {}): FieldCell {
  // A date the rules judge is held to the date shape too, tracked or not.
  const check = TRACKED_FIELDS.find((f) => f.key === key)?.check ?? (RULE_FIELDS.some((f) => f.key === key && f.date) ? 'date' : undefined);
  const ok = check ? passes(check, value) : true;
  return ok ? { status: 'STATED', value, ...extra } : refusal('WRITE_CHECK', `not a valid ${check} value`, value);
}

// The reason quotes what the source gave; the cell itself holds no value (requirement 5.4).
const refusal = (errorCode: string, reason: string, given: unknown): FieldCell =>
  refusedCell(errorCode, `${reason}; the source said ${String(JSON.stringify(given)).slice(0, 200)}`);

// The values the Workflow 4 check (validateFieldRules) judges: stored column name, the name the rule reports,
// and its input. This path has no second rule of its own for them.
interface RuleField {
  key: string;
  rule: string;
  input: keyof IpoFieldInput;
  date?: boolean;
  /** Judged by itself only (is it a real day?): its order against other dates is its contract check's. */
  aloneOnly?: boolean;
}
const RULE_FIELDS: ReadonlyArray<RuleField> = [
  { key: 'open_date', rule: 'open_date', input: 'openDate', date: true },
  { key: 'close_date', rule: 'close_date', input: 'closeDate', date: true },
  { key: 'allotment_date', rule: 'allotment_date', input: 'allotmentDate', date: true },
  { key: 'initiation_of_refunds_date', rule: 'refund_date', input: 'refundDate', date: true },
  { key: 'refund_date', rule: 'refund_date', input: 'refundDate', date: true, aloneOnly: true },
  { key: 'credit_date', rule: 'refund_date', input: 'refundDate', date: true, aloneOnly: true },
  { key: 'listing_date', rule: 'listing_date', input: 'listingDate', date: true },
  { key: 'price_range_min', rule: 'price_min', input: 'priceMin' },
  { key: 'price_range_max', rule: 'price_max', input: 'priceMax' },
  { key: 'final_price', rule: 'final_price', input: 'finalPrice' },
  { key: 'face_value', rule: 'face_value', input: 'faceValue' },
  { key: 'lot_size', rule: 'lot_size', input: 'lotSize' },
  { key: 'issue_size', rule: 'issue_size', input: 'issueSizeInr' },
];
// A fault of the band refuses both ends the answer gave: neither can be trusted alone.
const BAND_CODES = new Set(['PRICE_BAND_HALF', 'BAND_MAX_BELOW_MIN', 'BAND_CAP_OVER_120PCT', 'BAND_CAP_UNDER_105PCT']);

// Cross checks that read another of these go first, so a value they refuse is gone before it is read.
const CONTRACT_FIRST = ['issue_size_shares', 'refund_date'];
const contractRank = (field: string): number => {
  const first = CONTRACT_FIRST.indexOf(field);
  return first >= 0 ? first : CONTRACT_FIRST.length + NEW_FIELDS.findIndex((f) => f.key === field);
};

const ruleValue = (f: RuleField, v: unknown): string | number =>
  !f.date ? num(v) : v instanceof Date && !Number.isNaN(v.getTime()) ? istDayIso(v) : String(v);

interface Fault {
  code: string;
  message: string;
}

/** Pass 1: what refuses this value by itself, whatever else the answer holds. */
function faultAlone(row: SourceRowInput, key: string, value: unknown, ctx: FieldRuleContext): Fault | null {
  const rule = RULE_FIELDS.find((f) => f.key === key);
  if (rule) {
    // Half a band is a fact about the pair, so it waits for pass 2.
    const own = rejects(validateFieldRules({ [rule.input]: ruleValue(rule, value) }, ctx))
      .find((i) => i.field === rule.rule && i.code !== 'PRICE_BAND_HALF');
    if (own) return { code: own.code, message: own.message.replace(`${rule.rule}:`, `${key}:`) };
  }
  const cell = row.fields[key];
  if (cell.status === 'FAILED') return { code: cell.errorCode!, message: cell.reason! };
  return checkSourceCells({ ...row, fields: { [key]: cell } }).issues[0] ?? null;
}

/** Pass 2: the next cross-field fault among values that each passed alone, and the fields it refuses. */
function nextCrossFault(row: SourceRowInput, values: Record<string, unknown>, ctx: FieldRuleContext): [string[], Fault] | null {
  const judged = RULE_FIELDS.filter((f) => !f.aloneOnly && f.key in row.fields);
  const input = Object.fromEntries(judged.map((f) => [f.input, ruleValue(f, values[f.key])]));
  for (const issue of rejects(validateFieldRules(input as IpoFieldInput, ctx))) {
    const hit = judged.filter((f) => (BAND_CODES.has(issue.code) ? f.rule.startsWith('price_') : f.rule === issue.field));
    if (hit.length) return [hit.map((f) => f.key), issue];
  }
  const [issue] = checkSourceCells(row).issues.sort((a, b) => contractRank(a.field!) - contractRank(b.field!));
  return issue ? [[issue.field!], issue] : null;
}

/**
 * The one judge of an answer (requirement 5.4): each value alone, then the cross checks among only the values
 * that passed, one refusal at a time in an order the checks fix, never the answer's key order. A refused value
 * therefore refuses nothing else.
 */
function judge(
  row: SourceRowInput,
  values: Record<string, unknown>,
  ctx: FieldRuleContext
): SourceRowInput['fields'] {
  const refused: SourceRowInput['fields'] = {};
  const passed = { ...row.fields };
  const refuse = (key: string, fault: Fault) => {
    refused[key] = refusal(fault.code, fault.message, values[key]);
    delete passed[key];
  };
  for (const key of Object.keys(row.fields)) {
    const fault = faultAlone(row, key, values[key], ctx);
    if (fault) refuse(key, fault);
  }
  for (let next; (next = nextCrossFault({ ...row, fields: passed }, values, ctx)); ) {
    for (const key of next[0]) refuse(key, next[1]);
  }
  return { ...row.fields, ...refused };
}

/** The board decides which of the dated limits apply (requirement 4.3). A failed limits read saves nothing. */
async function ruleContext(db: AdminClaimDb, ipoId: string): Promise<FieldRuleContext> {
  const found = (await db.execute(sql`SELECT segment FROM ipos WHERE id = ${ipoId}`)) as { rows: Array<{ segment: string | null }> };
  const board = found.rows[0]?.segment;
  const limits = await dbLimitsLoader(db)();
  if (limits.length === 0) logger.warn({ ipoId }, '[source-rows] the regulatory_limits table returned no rows; the limit rules were NOT checked');
  return { segment: board === 'MAINBOARD' || board === 'SME' ? board : null, limits, today: istDayIso() };
}

/**
 * The row an answer lands on: the given page, else the IPO's own page, else the row already filed. An answer
 * filed before the page was known moves to it, so one page never becomes two rows.
 */
async function chittorgarhLink(db: AdminClaimDb, ipoId: string, given: string | null | undefined): Promise<string> {
  const own = (await db.execute(sql`
    SELECT COALESCE(${given || null}::text, (SELECT verifier_url FROM ipos WHERE id = ${ipoId}),
      (SELECT link FROM ipo_source_rows WHERE ipo_id = ${ipoId} AND source_type = 'CHITTORGARH'
        ORDER BY read_at DESC LIMIT 1)) AS link`)) as { rows: Array<{ link: string | null }> };
  const link = own.rows[0]?.link || WEB_LINKS.CHITTORGARH;
  if (link !== WEB_LINKS.CHITTORGARH) {
    await db.execute(sql`UPDATE ipo_source_rows SET link = ${link}, updated_at = now()
      WHERE ipo_id = ${ipoId} AND source_type = 'CHITTORGARH' AND link = ${WEB_LINKS.CHITTORGARH}
        AND NOT EXISTS (SELECT 1 FROM ipo_source_rows WHERE ipo_id = ${ipoId} AND source_type = 'CHITTORGARH' AND link = ${link})`);
  }
  return link;
}

/**
 * One web source's answer, keyed by field name (any key; TRACKED_FIELDS adds the check). Blank values are
 * left out, so they never wipe one. An answer matched to no IPO is not saved.
 */
export async function recordWebAnswers(
  db: unknown,
  input: {
    ipoId: string | null | undefined; source: WebSource; link?: string | null; values: Record<string, unknown>; units?: Record<string, string>;
    /** Cells the reader already refused (refusedCell), saved as given. */
    refused?: Record<string, FieldCell>;
  }
): Promise<void> {
  const { ipoId, source } = input;
  if (!FEATURE_FLAGS.ENABLE_SOURCE_ROWS || !ipoId) return;
  try {
    const given = Object.entries(input.values).filter(([, value]) => present(value));
    if (given.length === 0 && !input.refused) return;
    const store = db as AdminClaimDb;
    const fields: Record<string, FieldCell> = {};
    for (const [key, value] of given) {
      const unit = input.units?.[key] ?? (TRACKED_FIELDS.find((f) => f.key === key)?.money ? 'RUPEE' : undefined);
      fields[key] = answerCell(key, value, unit ? { unit } : {});
    }
    const link = source === 'CHITTORGARH' ? await chittorgarhLink(store, ipoId, input.link) : input.link || WEB_LINKS[source];
    const row: SourceRowInput = {
      ipoId,
      sourceType: source,
      link,
      publishedDate: null,
      dateUnknown: true,
      readAt: new Date().toISOString(), // app-clock-ok: the time of this read, never ordered against a database time
      fields,
    };
    // Cell by cell (requirement 5.3): checkSourceRow would refuse the whole answer for one bad value.
    const judged = given.length ? judge(row, input.values, await ruleContext(store, ipoId)) : fields;
    const saved = { ...judged, ...input.refused };
    const failed = Object.entries(saved).filter(([, cell]) => cell.status === 'FAILED');
    if (failed.length) {
      logger.warn({ ipoId, sourceType: source, refused: failed.map(([name, cell]) => `${name}:${cell.errorCode}`) }, '[source-rows] values refused');
    }
    await saveSourceRow(store, { ...row, fields: saved }, { readStatus: failed.length ? 'PARTIAL' : 'OK' });
  } catch (error) {
    const cause = (error as { cause?: { message?: string; code?: string } }).cause;
    logger.warn({ ipoId, sourceType: source, error: (error as Error).message, cause: cause?.message, code: cause?.code }, '[source-rows] answer not saved');
  }
}

/**
 * A price band a source printed and we refused (requirements 4.3 and 5.4). The reason quotes what was printed
 * and the cells replace that source's earlier band; a later good read replaces them. Never throws.
 */
export async function recordRefusedBand(
  db: unknown,
  ipoId: string,
  source: WebSource,
  band: { printed: unknown; reason: string }
): Promise<void> {
  const cell = refusal(band.reason.split(':')[0], band.reason, band.printed);
  await recordWebAnswers(db, { ipoId, source, values: {}, refused: { price_range_min: cell, price_range_max: cell } });
}

/** The scraper's own save: the BSE record carries its refusal on the BSE source key. */
export async function recordScrapedRefusal(
  repository: { sourceKeyDb: () => unknown },
  ipoId: string,
  record: unknown
): Promise<void> {
  const keys = (record as { sourceKeys?: Array<{ source: string; attrs?: Record<string, unknown> }> }).sourceKeys;
  const refused = keys?.find((k) => k.source === 'BSE')?.attrs?.priceBandRefused as { printed: unknown; reason: string } | undefined;
  if (!refused || !FEATURE_FLAGS.ENABLE_SOURCE_ROWS) return;
  await recordRefusedBand(repository.sourceKeyDb(), ipoId, 'BSE', refused);
}
