/**
 * The walk's read of a value ANOTHER writer already saved, for the tables it has no document or website
 * read path for. Asked only after every ranked source failed to supply: a stored value then closes the
 * plan row (SUPPLIED) with no write. Without this the row stayed open for ever (OD-311).
 */
import { eq, getTableColumns } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';

export interface StoredValue {
  present: boolean;
  /** The manifest source code that stored it, or null when none is known. */
  source: string | null;
}

export type StoredValueReader = (ipoId: string, tableName: string, camelFieldName: string) => Promise<StoredValue>;

/**
 * Table -> who wrote it when `field_sources` holds no record for the column. `null`: every writer of the
 * table records provenance, so a value without one is not counted.
 */
const UNRECORDED_WRITER: Readonly<Record<string, string | null>> = {
  financial_data: null,
  ipo_valuation: 'DOC', // the filing persister records provenance per pricing event, not per column
  brlm_track_record: 'DOC',
  anchor_investors: 'DOC', // provenance is per anchor row
  documents: 'DOC',
  registrars: 'REG',
  listing_performance: 'CHITTORGARH', // the listing step (report 25)
};

export const STORED_VALUE_TABLES: readonly string[] = Object.keys(UNRECORDED_WRITER);

export interface StoredValueReads {
  /** The column's value on every stored row of this IPO. */
  columnValues(ipoId: string, tableName: string, camelFieldName: string): Promise<unknown[]>;
  /** `field_sources.source` of the IPO-level record for the column, or null. */
  provenanceSource(ipoId: string, tableName: string, camelFieldName: string): Promise<string | null>;
}

const isStored = (v: unknown): boolean => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0);

export function makeStoredValueReader(reads: StoredValueReads): StoredValueReader {
  return async (ipoId, tableName, camelFieldName) => {
    const none: StoredValue = { present: false, source: null };
    if (!STORED_VALUE_TABLES.includes(tableName)) return none;
    if (!(await reads.columnValues(ipoId, tableName, camelFieldName)).some(isStored)) return none;
    const recorded = await reads.provenanceSource(ipoId, tableName, camelFieldName);
    // Every filing type records source 'DRHP' (the source enum note in filing-persister.ts).
    const source = recorded === 'DRHP' ? 'DOC' : recorded ?? UNRECORDED_WRITER[tableName];
    return source ? { present: true, source } : none;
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
};

/** The column read over drizzle. A table or column the schema does not have answers no values. */
export function makeColumnValuesRead(database: { select: (...args: any[]) => any }): StoredValueReads['columnValues'] {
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
