// Every source's own answer, the losing one too, in ipo_source_rows (write-path spec S2, D4, D34).
// Nothing here is shown on a page or picks a winner. A failed save is logged and never stops the caller.
import { sql } from 'drizzle-orm';
import { saveSourceRow, sourceTypeForWrite, type AdminClaimDb, type FieldCell, type SourceType } from '@ipodhan/shared/write-path';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { logger } from '../utils/logger.js';
import type { FieldFetcher } from './field-plan-walk.js';

type Check = 'positive' | 'percent' | 'date' | 'list' | 'by-year';

interface TrackedField {
  /** Stored column name; also the field plan's name. */
  key: string;
  check: Check;
  /** Property of a scraper's record. */
  scrape?: string;
  /** Name in the offer-document reader's output. */
  document?: string;
  /** Rupees or a count in every web read. A document prints money in its own unit (stored with the cell). */
  money?: boolean;
  /** Set when a source's record holds a figure that is not this field. */
  notFrom?: readonly WebSource[];
}

/** A new field is one line here. */
export const TRACKED_FIELDS: readonly TrackedField[] = [
  { key: 'price_range_min', check: 'positive', scrape: 'priceRangeMin', document: 'price_band_floor' },
  { key: 'price_range_max', check: 'positive', scrape: 'priceRangeMax', document: 'price_band_cap' },
  { key: 'lot_size', check: 'positive', scrape: 'lotSize', document: 'lot_size' },
  { key: 'open_date', check: 'date', scrape: 'openDate', document: 'open_date' },
  { key: 'close_date', check: 'date', scrape: 'closeDate', document: 'close_date' },
  // An exchange's `issueSize` is shares x floor price, our own reading and never the issue size (OD-263(2)).
  { key: 'issue_size', check: 'positive', scrape: 'issueSize', document: 'total_offer_amount_at_cap', money: true, notFrom: ['NSE', 'BSE'] },
  { key: 'issue_size_shares', check: 'positive', scrape: 'offeredShares', document: 'offer_shares_total' },
  { key: 'lead_managers', check: 'list', scrape: 'leadManagers', document: 'lead_managers' },
  { key: 'pe_at_floor', check: 'positive', document: 'pe_at_floor' },
  { key: 'pe_at_cap', check: 'positive', document: 'pe_at_cap' },
  { key: 'pat', check: 'by-year', document: 'pat_by_fy', money: true },
  { key: 'promoter_holding_pre_issue', check: 'percent', document: 'promoter_group_holding_pre_pct' },
  { key: 'initiation_of_refunds_date', check: 'date', document: 'refund_date' },
  { key: 'retail_shares_offered', check: 'positive', document: 'rsv_retail' },
];

// One row per source and IPO for web reads: the scraper and the field-plan walk land on the same row.
const WEB_LINKS = {
  NSE: 'https://www.nseindia.com/market-data/all-upcoming-issues-ipo',
  BSE: 'https://www.bseindia.com/publicissue.html',
  CHITTORGARH: 'https://www.chittorgarh.com/',
} as const;
export type WebSource = keyof typeof WEB_LINKS;
export const isWebSource = (s: string): s is WebSource => s in WEB_LINKS;

export const sourceRowsEnabled = (): boolean => FEATURE_FLAGS.ENABLE_SOURCE_ROWS;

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

interface SourcePage {
  ipoId: string;
  sourceType: SourceType;
  link: string;
  fields: Record<string, FieldCell>;
  publishedDate?: string | null;
  fingerprint?: string | null;
}

async function save(db: unknown, page: SourcePage): Promise<void> {
  if (Object.keys(page.fields).length === 0) return;
  await saveSourceRow(db as AdminClaimDb, {
    ...page,
    publishedDate: page.publishedDate ?? null,
    dateUnknown: !page.publishedDate,
    readAt: new Date().toISOString(), // app-clock-ok: the time of this read, never ordered against a database time
  });
}

async function quietly(what: { ipoId: string; sourceType: string }, run: () => Promise<void>): Promise<void> {
  if (!sourceRowsEnabled()) return;
  try {
    await run();
  } catch (error) {
    const cause = (error as { cause?: { message?: string; code?: string } }).cause;
    logger.warn({ ...what, error: (error as Error).message, cause: cause?.message, code: cause?.code }, '[source-rows] answer not saved');
  }
}

async function recordWebCells(db: unknown, ipoId: string, source: WebSource, given: string | null | undefined, fields: Record<string, FieldCell>): Promise<void> {
  await quietly({ ipoId, sourceType: source }, async () => {
    let link = given;
    if (!link && source === 'CHITTORGARH') {
      // The IPO's own page; else the row already filed, so one page never becomes two rows.
      const own = (await (db as AdminClaimDb).execute(sql`
        SELECT COALESCE((SELECT verifier_url FROM ipos WHERE id = ${ipoId}),
          (SELECT link FROM ipo_source_rows WHERE ipo_id = ${ipoId} AND source_type = 'CHITTORGARH' LIMIT 1)) AS link`)) as { rows: Array<{ link: string | null }> };
      link = own.rows[0]?.link;
    }
    await save(db, { ipoId, sourceType: source, link: link || WEB_LINKS[source], fields });
  });
}

/** A web reader's values, keyed by TRACKED_FIELDS key. Blank values are left out, so they never wipe one. */
export async function recordWebAnswers(
  db: unknown,
  input: { ipoId: string; source: WebSource; link?: string | null; values: Record<string, unknown>; units?: Record<string, string> }
): Promise<void> {
  const fields: Record<string, FieldCell> = {};
  for (const [key, value] of Object.entries(input.values)) {
    if (!present(value)) continue;
    const unit = input.units?.[key] ?? (TRACKED_FIELDS.find((f) => f.key === key)?.money ? 'RUPEE' : undefined);
    fields[key] = answerCell(key, value, (unit ? { unit } : {}) as Partial<FieldCell>);
  }
  // A band whose floor is above its cap fails as one (D203): neither end is a stated answer.
  const { price_range_min: floor, price_range_max: cap } = input.values;
  if (present(floor) && present(cap) && num(cap) < num(floor)) {
    for (const key of ['price_range_min', 'price_range_max']) {
      fields[key] = { status: 'FAILED', value: input.values[key], errorCode: 'WRITE_CHECK', reason: 'the floor is above the cap' } as FieldCell;
    }
  }
  await recordWebCells(db, input.ipoId, input.source, input.link, fields);
}

const snake = (name: string): string => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const camel = (key: string): string => key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/**
 * Which source won (D7): for each tracked field, the source field_sources names for the stored value, pointed at that
 * source's saved answer. Called after a write, so it records the decision and takes no part in it.
 */
export async function recordFieldWinners(db: unknown, ipoId: string): Promise<void> {
  await quietly({ ipoId, sourceType: 'WINNER' }, async () => {
    const run = db as AdminClaimDb;
    const names = TRACKED_FIELDS.map((f) => camel(f.key));
    const stored = (await run.execute(sql`
      SELECT table_name, row_key, field_name, source::text AS source, data_lineage->>'docType' AS doc_type FROM field_sources
       WHERE ipo_id = ${ipoId} AND field_name IN (${sql.join(names.map((n) => sql`${n}`), sql`, `)})`)) as {
      rows: Array<{ table_name: string; row_key: string | null; field_name: string; source: string; doc_type: string | null }>;
    };
    // A value that was cleared has no winner.
    await run.execute(sql`
      DELETE FROM ipo_field_winners w WHERE w.ipo_id = ${ipoId} AND w.field_name IN (${sql.join(names.map((n) => sql`${n}`), sql`, `)})
         AND NOT EXISTS (SELECT 1 FROM field_sources f WHERE f.ipo_id = w.ipo_id AND f.table_name = w.table_name
                          AND COALESCE(f.row_key, '') = w.row_key AND f.field_name = w.field_name)`);
    for (const f of stored.rows) {
      const type = sourceTypeForWrite(f.source, f.doc_type) ?? f.source;
      await run.execute(sql`
        INSERT INTO ipo_field_winners (ipo_id, table_name, row_key, field_name, winner_source_row_id, reason_code)
        VALUES (${ipoId}, ${f.table_name}, ${f.row_key ?? ''}, ${f.field_name},
          (SELECT id FROM ipo_source_rows WHERE ipo_id = ${ipoId} AND source_type = ${type}
             AND fields -> ${snake(f.field_name)} ->> 'status' = 'STATED' ORDER BY read_at DESC LIMIT 1),
          ${type === 'ADMIN' ? 'ADMIN' : 'RANK'})
        ON CONFLICT (ipo_id, table_name, row_key, field_name) DO UPDATE
          SET winner_source_row_id = EXCLUDED.winner_source_row_id, reason_code = EXCLUDED.reason_code, decided_at = now()`);
    }
  });
}

/** One scraper record, whatever the write path then does with it. */
export async function recordScrapedAnswers(db: unknown, ipoId: string, source: string, record: object): Promise<void> {
  if (!sourceRowsEnabled() || !isWebSource(source)) return;
  const raw = record as Record<string, unknown>;
  const unstated = new Set((raw.unstated as string[] | undefined) ?? []);
  const values = Object.fromEntries(TRACKED_FIELDS.flatMap((f) =>
    f.scrape && !unstated.has(f.scrape) && !f.notFrom?.includes(source) ? [[f.key, raw[f.scrape]]] : []));
  // A Chittorgarh row is the IPO's own page; the exchanges have one row per IPO.
  const link = source === 'CHITTORGARH' ? (raw.verifierUrl as string | undefined) : undefined;
  await recordWebAnswers(db, { ipoId, source, link, values });
  await recordFieldWinners(db, ipoId);
}

interface ReaderField {
  value?: unknown;
  check?: { name?: string; passed?: boolean };
  page?: number | null;
  quote?: string | null;
  source_text?: string | null;
}

/** One offer document's reading: every tracked value it prints, with its page and quote. */
export async function recordDocumentAnswers(
  db: unknown,
  input: { ipoId: string; documentId: string | null | undefined; sourceType: SourceType; unit?: string | null; readings: Record<string, ReaderField | null | undefined> }
): Promise<void> {
  await quietly({ ipoId: input.ipoId, sourceType: input.sourceType }, async () => {
    if (!input.documentId) return;
    const found = (await (db as AdminClaimDb).execute(sql`
      SELECT url, sha256, filing_date::text AS filing_date FROM documents WHERE id = ${input.documentId}`)) as {
      rows: Array<{ url: string; sha256: string | null; filing_date: string | null }>;
    };
    const doc = found.rows[0];
    if (!doc) return;
    const fields: Record<string, FieldCell> = {};
    for (const f of TRACKED_FIELDS) {
      const read = f.document ? input.readings[f.document] : undefined;
      if (!read || !present(read.value)) continue;
      const extra = { page: read.page && read.page > 0 ? read.page : null, quote: read.quote ?? read.source_text ?? null, ...(f.money && input.unit ? { unit: input.unit } : {}) };
      fields[f.key] = read.check?.passed
        ? answerCell(f.key, read.value, extra)
        : { status: 'FAILED', value: read.value, errorCode: 'READER_CHECK', reason: read.check?.name ?? 'no check', ...extra };
    }
    await save(db, { ipoId: input.ipoId, sourceType: input.sourceType, link: doc.url, fingerprint: doc.sha256, publishedDate: doc.filing_date, fields });
  });
}

/**
 * The field-plan walk's web fetchers, each also keeping what it answered. No extra request is made. DOC is
 * left out: the document save records each document's reading. Rows of a child table (a row key) are not
 * tracked, so one year never replaces the others.
 */
export function recordingFetchers(db: unknown, fetchers: Record<string, FieldFetcher>): Record<string, FieldFetcher> {
  return Object.fromEntries(Object.entries(fetchers).map(([source, fetch]) => {
    if (!isWebSource(source)) return [source, fetch];
    const recording: FieldFetcher = async (...args) => {
      const answer = await fetch(...args);
      const [ipoId, , rowKey, fieldName] = args;
      if (!sourceRowsEnabled() || rowKey || !TRACKED_FIELDS.some((f) => f.key === fieldName)) return answer;
      if (answer.outcome === 'SUPPLIED' && !answer.credited) {
        await recordWebAnswers(db, { ipoId, source, values: { [fieldName]: answer.value } });
      } else if (answer.outcome === 'CHECK_FAILED') {
        await recordWebCells(db, ipoId, source, null, { [fieldName]: { status: 'FAILED', value: answer.value ?? null, errorCode: 'WRITE_CHECK', reason: answer.reason } });
      }
      return answer;
    };
    return [source, recording];
  }));
}
