/**
 * The dates after the close (basis of allotment, refunds, shares credited) as an offer document
 * prints them. They are tentative: one counts only while the IPO's schedule still matches the
 * document's (D203 fix 1; write-path spec section 1.1).
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '@ipodhan/shared/db/schema';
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

/** Same, from a repository whose update has just run: the change is what the write carried, less what it dropped. */
export async function clearDocumentDatesAfterWrite(
  repository: unknown,
  ipoId: string,
  before: Schedule,
  written: Record<string, unknown>,
  dropped: readonly string[]
): Promise<void> {
  const db = (repository as { db?: { execute(q: unknown): Promise<unknown> } }).db;
  if (!db) return;
  const after = Object.fromEntries(Object.entries(written).filter(([k]) => !dropped.includes(k))) as Schedule;
  const cleared = await clearDocumentDatesOfAnOldSchedule(db, ipoId, before, after);
  if (cleared.length > 0) logger.warn({ ipoId, cleared }, 'schedule moved: dates a document printed for the old one were removed');
}

/**
 * The close or allotment date has just moved: a date taken from a document for the old schedule is
 * removed, so the page shows awaited until a source states the new one. Exchange and admin values stay.
 */
export async function clearDocumentDatesOfAnOldSchedule(
  db: { execute(q: unknown): Promise<unknown> },
  ipoId: string,
  before: Schedule,
  after: Schedule
): Promise<string[]> {
  const moved = (['closeDate', 'allotmentDate'] as const).some((k) => {
    const a = before[k] ? toUtcEpochDay(before[k] as string | Date) : null;
    const b = after[k] ? toUtcEpochDay(after[k] as string | Date) : null;
    return a !== null && b !== null && a !== b;
  });
  if (!moved) return [];
  const cleared: string[] = [];
  const orm = db as unknown as NodePgDatabase<typeof schema>;
  const { fieldSources, ipoDetails } = schema;
  for (const field of DOCUMENT_TENTATIVE_DATE_FIELDS) {
    await orm.transaction(async (tx) => {
      const gone = await tx
        .delete(fieldSources)
        .where(and(
          eq(fieldSources.ipoId, ipoId), eq(fieldSources.tableName, 'ipo_details'), eq(fieldSources.fieldName, field),
          inArray(sql`${fieldSources.source}::text`, [...DOCUMENT_PATH_SOURCES])
        ))
        .returning({ id: fieldSources.id });
      if (gone.length === 0) return;
      await tx.update(ipoDetails).set({ [field]: null, updatedAt: new Date() } as never).where(eq(ipoDetails.ipoId, ipoId));
      cleared.push(field);
    });
  }
  return cleared;
}

/** A Chittorgarh date that differs from the document's is flagged; the document's stays (coordinator ruling, 28 Dec). */
export async function flagChittorgarhDate(db: unknown, ipoId: string, field: string, documentValue: unknown, cgValue: unknown): Promise<void> {
  const a = documentValue ? toUtcEpochDay(documentValue as string | Date) : null;
  const b = cgValue ? toUtcEpochDay(cgValue as string | Date) : null;
  if (a === null || b === null || a === b) return;
  await new DataConflictsRepository(db as never, getRedisClient()).upsertConflict({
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
