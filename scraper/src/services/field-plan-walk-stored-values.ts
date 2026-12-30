/**
 * The walk's read of a value ANOTHER writer already saved, for the tables it has no document or website
 * read path for. Asked only after every ranked source failed to supply: a stored value then closes the
 * plan row (SUPPLIED) with no write. Without this the row stayed open for ever (OD-311).
 *
 * A document value counts only when a document the field may be read from is proven: a draft or
 * out-of-family figure must stay open (OD-96).
 */
import { eq, getTableColumns } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { familyForField } from '../../config/plan-supersession-rule.mjs';
import { toUtcEpochMs } from '../utils/date-string-parsing.js';

export interface StoredValue {
  present: boolean;
  /** The manifest source code that stored it, or null when none is known. */
  source: string | null;
  /** The document a `DOC` value was read from. */
  documentId?: string;
  documentType?: string;
  sha256?: string;
}

export type StoredValueReader = (ipoId: string, tableName: string, camelFieldName: string, fieldName: string) => Promise<StoredValue>;

export interface StoredProvenance {
  source: string;
  documentId: string | null;
}

export interface FieldSourceRow {
  fieldName: string;
  rowKey?: string | null;
  source: string;
  dataLineage?: unknown;
  updatedAt?: Date | string | null;
}

/** Records of one write land within this many milliseconds of each other. */
const SAME_WRITE_MS = 60_000;

const documentIdOf = (r: FieldSourceRow): string | null => (r.dataLineage as { documentId?: string } | null)?.documentId ?? null;

/**
 * The provenance of one column. A row table's per-column filing record carries no document id: the
 * document is on the record the SAME write left for the whole row (`ipo_valuation.PROSPECTUS`) or for
 * the table (`ipo_intermediaries.rows`), so it is read from there.
 */
export function columnProvenance(records: readonly FieldSourceRow[], camelFieldName: string): StoredProvenance[] {
  // NaN when the write time is unreadable, so such a record never pairs with a whole-row record.
  const at = (r: FieldSourceRow) => toUtcEpochMs(r.updatedAt) ?? Number.NaN;
  return records
    .filter((r) => r.fieldName === camelFieldName)
    .map((r) => {
      let documentId = documentIdOf(r);
      if (!documentId && r.source === 'DRHP' && r.rowKey) {
        const whole = records.find(
          (w) =>
            !w.rowKey && w.source === 'DRHP' && (w.fieldName === r.rowKey || w.fieldName === 'rows') &&
            documentIdOf(w) !== null && Math.abs(at(w) - at(r)) <= SAME_WRITE_MS
        );
        if (whole) documentId = documentIdOf(whole);
      }
      return { source: r.source, documentId };
    });
}

export interface StoredDocument {
  id: string;
  type: string;
  sha256: string | null;
  extractionStatus: string | null;
  isActive: boolean | null;
  filingDate: string | null;
}

/** Writers of the tables that keep no `field_sources` record. A document writer is never assumed. */
const UNRECORDED_WRITER: Readonly<Record<string, string>> = {
  registrars: 'REG',
  listing_performance: 'CHITTORGARH', // the listing step (report 25)
};

export const STORED_VALUE_TABLES: readonly string[] = [
  'financial_data',
  'ipo_valuation',
  'brlm_track_record',
  'anchor_investors',
  'documents',
  'registrars',
  'listing_performance',
];

export interface StoredValueReads {
  /** The column's value on every stored row of this IPO. */
  columnValues(ipoId: string, tableName: string, camelFieldName: string): Promise<unknown[]>;
  /** Every `field_sources` record of the column, whatever its row key. */
  provenance(ipoId: string, tableName: string, camelFieldName: string): Promise<StoredProvenance[]>;
  documents(ipoId: string): Promise<StoredDocument[]>;
  /** The manifest's `documentType` for the field. */
  manifestDocumentType(tableName: string, fieldName: string): string | undefined;
}

const isStored = (v: unknown): boolean => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0);

export function makeStoredValueReader(
  reads: StoredValueReads,
  tables: readonly string[] = STORED_VALUE_TABLES
): StoredValueReader {
  return async (ipoId, tableName, camelFieldName, fieldName) => {
    const none: StoredValue = { present: false, source: null };
    if (!tables.includes(tableName)) return none;
    if (!(await reads.columnValues(ipoId, tableName, camelFieldName)).some(isStored)) return none;

    const manifestType = reads.manifestDocumentType(tableName, fieldName);
    const usable = (d: StoredDocument): boolean =>
      // A draft is never proof: its figure may have been refused against a later document (OD-96).
      d.type !== 'DRHP' && d.extractionStatus === 'COMPLETED' && d.isActive !== false && (familyForField(manifestType, d.type) as ReadonlyArray<string>).includes(d.type);
    const fromDocument = (d: StoredDocument): StoredValue => ({
      present: true,
      source: 'DOC',
      documentId: d.id,
      documentType: d.type,
      sha256: d.sha256 ?? undefined,
    });

    // The value of `documents` is the document row's own, so the row is its proof.
    if (tableName === 'documents') {
      const doc = (await reads.documents(ipoId)).find((d) => usable(d) && d.filingDate !== null);
      return doc ? fromDocument(doc) : none;
    }

    const records = await reads.provenance(ipoId, tableName, camelFieldName);
    if (records.length === 0) {
      const writer = UNRECORDED_WRITER[tableName];
      return writer ? { present: true, source: writer } : none;
    }
    // Every filing type records source 'DRHP' (the source enum note in filing-persister.ts).
    const filings = records.filter((r) => r.source === 'DRHP');
    if (filings.length === 0) return { present: true, source: records[0].source };
    const documents = await reads.documents(ipoId);
    const proven = documents.find((d) => usable(d) && filings.some((r) => r.documentId === d.id));
    return proven ? fromDocument(proven) : none;
  };
}

/** Table name -> schema export and its IPO column; `registrars` is reached through `ipos.registrar_id`. */
const SCHEMA_OF: Readonly<Record<string, { exportName: string; ipoColumn: string }>> = {
  financial_data: { exportName: 'financialData', ipoColumn: 'ipoId' },
  ipo_valuation: { exportName: 'ipoValuation', ipoColumn: 'ipoId' },
  brlm_track_record: { exportName: 'brlmTrackRecord', ipoColumn: 'sourceIpoId' },
  anchor_investors: { exportName: 'anchorInvestors', ipoColumn: 'ipoId' },
  documents: { exportName: 'documents', ipoColumn: 'ipoId' },
  listing_performance: { exportName: 'listingPerformance', ipoColumn: 'ipoId' },
  // Outside STORED_VALUE_TABLES (the walk reads these itself); the closed-IPO settlement names them.
  ipos: { exportName: 'ipos', ipoColumn: 'id' },
  ipo_details: { exportName: 'ipoDetails', ipoColumn: 'ipoId' },
  ipo_intermediaries: { exportName: 'ipoIntermediaries', ipoColumn: 'ipoId' },
  promoters: { exportName: 'promoters', ipoColumn: 'ipoId' },
};

type Database = { select: (...args: any[]) => any };

/** Whether a stored value of this field can be read at all; a computed or renamed field has no column. */
export function hasStoredColumn(tableName: string, camelFieldName: string): boolean {
  const all = schema as Record<string, any>;
  const exportName = tableName === 'registrars' ? 'registrars' : SCHEMA_OF[tableName]?.exportName;
  const table = exportName ? all[exportName] : undefined;
  return !!table && camelFieldName in (getTableColumns(table) as Record<string, unknown>);
}

/** The column read over drizzle. A table or column the schema does not have answers no values. */
export function makeColumnValuesRead(database: Database): StoredValueReads['columnValues'] {
  return async (ipoId, tableName, camelFieldName) => {
    const all = schema as Record<string, any>;
    if (tableName === 'registrars') {
      const column = (getTableColumns(schema.registrars) as Record<string, any>)[camelFieldName];
      if (!column) return [];
      const rows = await database
        .select({ value: column })
        .from(schema.ipos)
        .innerJoin(schema.registrars, eq(schema.ipos.registrarId, schema.registrars.id))
        .where(eq(schema.ipos.id, ipoId));
      return rows.map((r: { value: unknown }) => r.value);
    }
    const target = SCHEMA_OF[tableName];
    const table = target ? all[target.exportName] : undefined;
    const columns = table ? (getTableColumns(table) as Record<string, any>) : undefined;
    const column = columns?.[camelFieldName];
    if (!target || !column) return [];
    const rows = await database.select({ value: column }).from(table).where(eq(columns![target.ipoColumn], ipoId));
    return rows.map((r: { value: unknown }) => r.value);
  };
}

export function makeStoredDocumentsRead(database: Database): StoredValueReads['documents'] {
  return async (ipoId) =>
    database
      .select({
        id: schema.documents.id,
        type: schema.documents.type,
        sha256: schema.documents.sha256,
        extractionStatus: schema.documents.extractionStatus,
        isActive: schema.documents.isActive,
        filingDate: schema.documents.filingDate,
      })
      .from(schema.documents)
      .where(eq(schema.documents.ipoId, ipoId));
}
