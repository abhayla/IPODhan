// Every source's own answer, the losing one too, in ipo_source_rows (write-path spec S2, D4, D34).
// Nothing here is shown on a page or picks a winner. A failed save is logged and never stops the caller.
import { sql } from 'drizzle-orm';
import { saveSourceRow, type AdminClaimDb, type FieldCell } from '@ipodhan/shared/write-path';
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
  v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0);

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(String(v).replace(/,/g, '')));

function passes(check: Check, v: unknown): boolean {
  switch (check) {
    case 'positive': return Number.isFinite(num(v)) && num(v) > 0;
    case 'percent': return Number.isFinite(num(v)) && num(v) >= 0 && num(v) <= 100;
    case 'date': return v instanceof Date ? !Number.isNaN(v.getTime()) : /^\d{4}-\d{2}-\d{2}/.test(String(v));
    case 'list': return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim() !== '');
    case 'by-year': return typeof v === 'object' && Object.values(v as object).every((x) => Number.isFinite(num(x)));
  }
}

export function answerCell(key: string, value: unknown, extra: Partial<FieldCell> = {}): FieldCell {
  const field = TRACKED_FIELDS.find((f) => f.key === key);
  const ok = field ? passes(field.check, value) : true;
  return ok
    ? { status: 'STATED', value, ...extra }
    : { status: 'FAILED', value, errorCode: 'WRITE_CHECK', reason: `not a valid ${field?.check} value`, ...extra };
}

/** The IPO's own Chittorgarh page; else the row already filed, so one page never becomes two rows. */
async function chittorgarhLink(db: AdminClaimDb, ipoId: string): Promise<string | null> {
  const own = (await db.execute(sql`
    SELECT COALESCE((SELECT verifier_url FROM ipos WHERE id = ${ipoId}),
      (SELECT link FROM ipo_source_rows WHERE ipo_id = ${ipoId} AND source_type = 'CHITTORGARH' LIMIT 1)) AS link`)) as { rows: Array<{ link: string | null }> };
  return own.rows[0]?.link ?? null;
}

/**
 * One web source's answer, keyed by field name (any key; TRACKED_FIELDS adds the check). Blank values are
 * left out, so they never wipe one. An answer matched to no IPO is not saved.
 */
export async function recordWebAnswers(
  db: unknown,
  input: { ipoId: string | null | undefined; source: WebSource; link?: string | null; values: Record<string, unknown>; units?: Record<string, string> }
): Promise<void> {
  const { ipoId, source } = input;
  if (!FEATURE_FLAGS.ENABLE_SOURCE_ROWS || !ipoId) return;
  try {
    const fields: Record<string, FieldCell> = {};
    for (const [key, value] of Object.entries(input.values)) {
      if (!present(value)) continue;
      const unit = input.units?.[key] ?? (TRACKED_FIELDS.find((f) => f.key === key)?.money ? 'RUPEE' : undefined);
      fields[key] = answerCell(key, value, unit ? { unit } : {});
    }
    if (Object.keys(fields).length === 0) return;
    const store = db as AdminClaimDb;
    const link = input.link || (source === 'CHITTORGARH' ? await chittorgarhLink(store, ipoId) : null) || WEB_LINKS[source];
    await saveSourceRow(store, {
      ipoId,
      sourceType: source,
      link,
      publishedDate: null,
      dateUnknown: true,
      readAt: new Date().toISOString(), // app-clock-ok: the time of this read, never ordered against a database time
      fields,
    });
  } catch (error) {
    const cause = (error as { cause?: { message?: string; code?: string } }).cause;
    logger.warn({ ipoId, sourceType: source, error: (error as Error).message, cause: cause?.message, code: cause?.code }, '[source-rows] answer not saved');
  }
}
