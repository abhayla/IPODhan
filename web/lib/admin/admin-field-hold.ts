/**
 * The dynamic admin page names a table by its schema export (`financialData`) and a field by the
 * key it was sent (`lot_size`); the ONE admin write and the stored holds name them by SQL table
 * (`financial_data`) and schema property (`lotSize`). Both translations come from the Drizzle
 * schema, never from a list kept here (requirement 8.2). Server only.
 */
import { getTableColumns, getTableName } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { and, eq } from 'drizzle-orm';
import { fieldProtectionMetadata } from '@ipodhan/shared/db/schema';
import { DYNAMIC_TABLE_NAMES, resolveDynamicTable } from '@/lib/admin/dynamic-table-allow-list';

/** The key a record field is sent to the dynamic form under (GET /api/admin/dynamic/[table]/[id]). */
export function formFieldName(property: string): string {
  return property.replace(/[A-Z]/g, (l) => `_${l.toLowerCase()}`);
}

/** SQL table and property names for what the caller sent; an unknown name passes through so the write refuses it by name. */
export function resolveHoldNames(tableName: string, fieldName: string): { tableName: string; fieldName: string } {
  for (const name of DYNAMIC_TABLE_NAMES) {
    const table = resolveDynamicTable(name, 'read') as PgTable;
    if (name !== tableName && getTableName(table) !== tableName) continue;
    const match = Object.entries(getTableColumns(table)).find(
      ([property, column]) => property === fieldName || column.name === fieldName || formFieldName(property) === fieldName
    );
    return { tableName: getTableName(table), fieldName: match ? match[0] : fieldName };
  }
  return { tableName, fieldName };
}

/** The fields of this one-row table an admin hold is stored for, as the form names them. Read from the database, not a cache. */
export async function readHeldFormNames(db: any, ipoId: string, sqlTableName: string): Promise<string[]> {
  const rows: Array<{ fieldName: string }> = await db
    .select({ fieldName: fieldProtectionMetadata.fieldName })
    .from(fieldProtectionMetadata)
    .where(
      and(
        eq(fieldProtectionMetadata.ipoId, ipoId),
        eq(fieldProtectionMetadata.tableName, sqlTableName),
        eq(fieldProtectionMetadata.isProtected, true)
      )
    );
  return rows.map((r) => formFieldName(r.fieldName));
}
