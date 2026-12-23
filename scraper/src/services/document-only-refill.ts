/**
 * D52 / OD-262: after a Chittorgarh value is cleared, will a document put a value back? The answer is
 * the field-plan walk's own DOC fetcher, run on the column as it will be (empty, no provenance), so the
 * dry run and the live refill cannot disagree on the rule. Reads only. The walk's write checks can
 * still refuse the value, so `refill` is a prediction.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { buildDocFetcher, DOC_READABLE_TABLES, type DocFetcherDeps } from './field-plan-walk-doc-fetcher.js';
import { manifestFieldEntry, makeReceiptMarkReader, makeRecordedVersionReader } from './field-plan-walk-deps.js';
import { loadSupersessionInputs } from './plan-supersession.js';
import { WALK_ONLY_FINANCIAL_DATA_COLUMNS } from './filing-clearable-columns.js';
import type { RereadExecutor } from './reread-answer-clear.js';

export interface RefillPrediction {
  refill: boolean;
  /** The document type that refills it, or why the page shows a blank. */
  detail: string;
}

export interface ClearedColumn {
  ipoId: string;
  tableName: string;
  property: string;
  sqlColumn: string;
}

const rowsOf = (r: unknown): Record<string, unknown>[] => (r as { rows: Record<string, unknown>[] }).rows;
const blank = (detail: string): RefillPrediction => ({ refill: false, detail });

export async function predictRefill(executor: RereadExecutor, target: ClearedColumn): Promise<RefillPrediction> {
  const { ipoId, tableName, property, sqlColumn } = target;
  const walkOnly = `${tableName}.${property}` in WALK_ONLY_FINANCIAL_DATA_COLUMNS;
  if (walkOnly) return blank('the filing reader never writes this column');

  const names = sql`(${property}, ${sqlColumn})`;
  const printed = rowsOf(
    await executor.execute(sql`
      SELECT 1 FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
       WHERE d.ipo_id = ${ipoId}::uuid AND d.is_active IS NOT FALSE AND r.table_name = ${tableName}
         AND r.row_key = '' AND r.field_name IN ${names} AND r.value IS NOT NULL LIMIT 1`)
  );
  if (printed.length === 0) {
    const [read] = rowsOf(
      await executor.execute(sql`
        SELECT count(*)::int AS documents,
               count(*) FILTER (WHERE EXISTS (SELECT 1 FROM document_field_receipts r WHERE r.document_id = d.id))::int AS recorded
          FROM documents d
         WHERE d.ipo_id = ${ipoId}::uuid AND d.is_active IS NOT FALSE AND d.extraction_status = 'COMPLETED'`)
    );
    if (Number(read.documents) === 0) return blank('no document has been read');
    if (Number(read.recorded) === 0) return blank('unknown: the documents were read before their values were recorded');
    return blank('no document printed it');
  }
  if (!DOC_READABLE_TABLES.includes(tableName)) {
    return blank(`a document prints another value, but only a new read of a document writes ${tableName}`);
  }
  const planned = rowsOf(
    await executor.execute(sql`
      SELECT 1 FROM ipo_field_plan WHERE ipo_id = ${ipoId}::uuid AND table_name = ${tableName} AND row_key = ''
         AND field_name IN ${names} LIMIT 1`)
  );
  if (planned.length === 0) return blank('no plan row, so nothing asks the document again');

  const database = executor as unknown as typeof import('@ipodhan/shared').db;
  const read = async (table: typeof schema.ipos | typeof schema.ipoDetails, key: 'id' | 'ipoId') => {
    const column = key === 'id' ? schema.ipos.id : schema.ipoDetails.ipoId;
    const [row] = await database.select().from(table).where(eq(column, ipoId)).limit(1);
    if (!row) return null;
    const emptied = (table === schema.ipos) === (tableName === 'ipos');
    return emptied ? { ...row, [property]: null } : row;
  };

  const fetcher = buildDocFetcher({
    fieldSources: { findByField: async () => null } as unknown as DocFetcherDeps['fieldSources'],
    ipoRepository: { findById: () => read(schema.ipos, 'id') } as unknown as DocFetcherDeps['ipoRepository'],
    ipoDetailsReader: { findByIpoId: () => read(schema.ipoDetails, 'ipoId') as Promise<Record<string, unknown> | null> },
    documentRepository: {
      findByIPO: () => database.select().from(schema.documents).where(eq(schema.documents.ipoId, ipoId)),
    } as unknown as DocFetcherDeps['documentRepository'],
    manifestDocumentType: (table, field) => manifestFieldEntry(table, field)?.documentType,
    isDocCapable: (table, field) => manifestFieldEntry(table, field)?.capability?.DOC?.capable === true,
    receiptReader: async () => (await loadSupersessionInputs(database as never, ipoId)).receipts,
    receiptMarkReader: makeReceiptMarkReader(database),
    recordedVersionReader: makeRecordedVersionReader(database),
    // The same refusals the walk honours, so a column it will not refill is not reported as refillable.
    openFailuresReader: (id: string) =>
      database
        .select()
        .from(schema.fieldExtractionFailures)
        .where(and(eq(schema.fieldExtractionFailures.ipoId, id), isNull(schema.fieldExtractionFailures.resolvedAt))),
  });
  const answer = await fetcher(ipoId, tableName, '', sqlColumn);
  if (answer.outcome === 'SUPPLIED' && answer.value !== null && answer.value !== undefined) {
    return { refill: true, detail: answer.documentType ?? 'document' };
  }
  return blank('reason' in answer && answer.reason ? answer.reason : answer.outcome);
}
