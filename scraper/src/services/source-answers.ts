// Every source's own answer, the losing one too, in ipo_source_rows (write-path spec S2, D4, D34).
// Nothing here is shown on a page or picks a winner. A failed save is logged and never stops the caller.
import { sql } from 'drizzle-orm';
import { checkSourceCells, saveSourceRow, type AdminClaimDb, type FieldCell, type SourceRowInput } from '@ipodhan/shared/write-path';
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
    : { status: 'FAILED', errorCode: 'WRITE_CHECK', reason: `not a valid ${field?.check} value` };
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
    /** Cells the reader already refused. Saved as given: the check below would drop the printed value. */
    refused?: Record<string, FieldCell>;
  }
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
    if (Object.keys(fields).length === 0 && !input.refused) return;
    const store = db as AdminClaimDb;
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
    const checked = checkSourceCells(row);
    if (checked.issues.length) {
      logger.warn({ ipoId, sourceType: source, refused: checked.issues.map((i) => `${i.field}:${i.code}`) }, '[source-rows] values refused');
    }
    await saveSourceRow(store, { ...row, fields: { ...checked.fields, ...input.refused } });
  } catch (error) {
    const cause = (error as { cause?: { message?: string; code?: string } }).cause;
    logger.warn({ ipoId, sourceType: source, error: (error as Error).message, cause: cause?.message, code: cause?.code }, '[source-rows] answer not saved');
  }
}

/**
 * A price band a source printed and we refused (requirement 4.3, D36 rule 5). The cells keep what was printed,
 * so they replace that source's earlier band; a later good read replaces them. Never throws.
 */
export async function recordRefusedBand(
  db: unknown,
  ipoId: string,
  source: WebSource,
  band: { printed: unknown; reason: string }
): Promise<void> {
  const cell: FieldCell = { status: 'FAILED', value: band.printed, errorCode: band.reason.split(':')[0], reason: band.reason };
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
