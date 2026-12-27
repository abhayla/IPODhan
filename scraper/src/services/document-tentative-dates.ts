/**
 * The dates after the close (basis of allotment, refunds, shares credited) as an offer document
 * prints them. They are tentative: one counts only while the IPO's schedule still matches the
 * document's (D203 fix 1; write-path spec section 1.1).
 */
import { sql } from 'drizzle-orm';
import { removeDocumentSuppliedDates } from '@ipodhan/shared/repositories/ipo-repository';
import { toUtcEpochDay } from '../utils/date-string-parsing.js';
import { DOCUMENT_TENTATIVE_DATE_FIELDS, DOCUMENT_PATH_SOURCES } from '@ipodhan/shared/repositories/field-sources-repository';
import { DataConflictsRepository } from '@ipodhan/shared/repositories';
import { getRedisClient } from '@ipodhan/shared';
import logger from '../utils/logger.js';

export interface Schedule {
  closeDate?: unknown;
  allotmentDate?: unknown;
  basisDate?: unknown;
}

/** Null when the document's date may be used; otherwise why not. */
export function tentativeDateRefusal(document: Schedule, ipo: Schedule): string | null {
  const day = (v: unknown) => (v === null || v === undefined || v === '' ? null : toUtcEpochDay(v as string | Date));
  const docClose = day(document.closeDate);
  const ipoClose = day(ipo.closeDate);
  if (docClose === null || ipoClose === null) return 'the close date is not known on both sides';
  if (docClose !== ipoClose) return 'the close date has moved since the document';
  for (const [name, doc, held] of [
    ['allotment', document.allotmentDate ?? document.basisDate, ipo.allotmentDate],
    ['basis of allotment', document.basisDate, ipo.basisDate],
  ] as const) {
    const a = day(doc);
    const b = day(held);
    if (a !== null && b !== null && a !== b) return `the ${name} date has moved since the document`;
  }
  return null;
}

const COLUMN: Record<string, string> = {
  basisOfAllotmentDate: 'basis_of_allotment_date',
  initiationOfRefundsDate: 'initiation_of_refunds_date',
  creditOfSharesDate: 'credit_of_shares_date',
};

/** Same, through a repository that has just written the IPO: its cached page data is dropped with the date. */
export async function clearDocumentDatesAfterWrite(repository: unknown, ipo: { id: string; slug?: string | null }): Promise<void> {
  const repo = repository as { db?: Db; invalidateIpoCache?: (id: string, slug: string) => Promise<void> };
  if (!repo.db) return;
  const cleared = await clearDocumentDatesOfAnOldSchedule(repo.db, ipo.id);
  if (cleared.length > 0) await repo.invalidateIpoCache?.(ipo.id, ipo.slug ?? '');
}

type Db = { execute(q: unknown): Promise<unknown> };

/**
 * A date taken from a document for a schedule the IPO no longer has is removed, so the page shows awaited
 * until a source states the new one. Judged from what is stored (the document's schedule rides in the
 * value's provenance), so a missed run is repaired by the next one. Exchange and admin values stay.
 * Never throws: the write it follows has already committed.
 */
export async function clearDocumentDatesOfAnOldSchedule(db: Db, ipoId: string): Promise<string[]> {
  try {
    const res = (await db.execute(sql`
      select f.field_name as field, f.source::text as source, f.data_lineage->'schedule' as schedule,
             i.close_date::text as "closeDate", i.allotment_date::text as "allotmentDate",
             d.basis_of_allotment_date::text as "basisDate"
        from field_sources f
        join ipos i on i.id = f.ipo_id
        left join ipo_details d on d.ipo_id = f.ipo_id
       where f.ipo_id = ${ipoId}::uuid and f.table_name = 'ipo_details' and f.data_lineage ? 'schedule'`)) as {
      rows?: Array<Schedule & { field: string; source: string; schedule: Schedule }>;
    };
    const old = (res.rows ?? []).filter(
      (r) =>
        DOCUMENT_TENTATIVE_DATE_FIELDS.has(r.field) &&
        DOCUMENT_PATH_SOURCES.has(r.source as never) &&
        tentativeDateRefusal(r.schedule, {
          closeDate: r.closeDate,
          allotmentDate: r.allotmentDate,
          basisDate: r.field === 'basisOfAllotmentDate' ? null : r.basisDate,
        }) !== null
    );
    if (old.length === 0) return [];
    const cleared = await removeDocumentSuppliedDates(
      db as unknown as Parameters<typeof removeDocumentSuppliedDates>[0], ipoId,
      old.map((r) => r.field) as unknown as Parameters<typeof removeDocumentSuppliedDates>[2], [...DOCUMENT_PATH_SOURCES]
    );
    if (cleared.length > 0) logger.warn({ ipoId, cleared }, 'schedule moved: dates a document printed for the old one were removed');
    return cleared;
  } catch (error) {
    logger.warn({ ipoId, error: (error as Error).message, cause: (error as { cause?: { message?: string } }).cause?.message }, 'document dates of an old schedule: not checked, retried on the next write');
    return [];
  }
}

/** A Chittorgarh date that differs from the document's is flagged; the document's stays (coordinator ruling, 28 Dec). */
export async function flagChittorgarhDate(db: unknown, ipoId: string, field: string, documentValue: unknown, cgValue: unknown): Promise<void> {
  const a = documentValue ? toUtcEpochDay(documentValue as string | Date) : null;
  const b = cgValue ? toUtcEpochDay(cgValue as string | Date) : null;
  if (a === null || b === null || a === b) return;
  await new DataConflictsRepository(db as ConstructorParameters<typeof DataConflictsRepository>[0], getRedisClient()).upsertConflict({
    ipoId, tableName: 'ipo_details', rowKey: '', fieldName: field,
    source1: 'DRHP', value1: String(documentValue),
    source2: 'CHITTORGARH', value2: String(cgValue),
    resolvedSource: 'DRHP', resolutionReason: 'SOURCE_PRIORITY', severity: 'WARNING',
  });
}

/** The daily Chittorgarh read, against the refund and credit dates a document supplied. */
export async function flagChittorgarhPageDates(
  db: { execute(q: unknown): Promise<unknown> },
  ipoId: string,
  page: { refundDate?: unknown; creditDate?: unknown }
): Promise<void> {
  for (const [field, cgValue] of [['initiationOfRefundsDate', page.refundDate], ['creditOfSharesDate', page.creditDate]] as const) {
    if (!cgValue) continue;
    const res = (await db.execute(sql`
      select d.${sql.identifier(COLUMN[field])}::text as value from ipo_details d
        join field_sources f on f.ipo_id = d.ipo_id and f.table_name = 'ipo_details' and f.field_name = ${field}
       where d.ipo_id = ${ipoId}::uuid and f.source::text = 'DRHP'`)) as { rows: Array<{ value: string | null }> };
    await flagChittorgarhDate(db, ipoId, field, res.rows[0]?.value, cgValue);
  }
}
