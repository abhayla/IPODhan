import { getTableColumns } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { ipos } from '@ipodhan/shared/db/schema';
import { RETIRED_IPO_COLUMNS } from '@/lib/db/retired-ipo-columns';

// OD-172: the admin GMP screens are removed. The generic admin tools (dynamic table
// editor, list, IPO editor) introspect and select through these two helpers, so the
// retired `ipos` GMP columns are neither shown nor writable there.

export function adminVisibleColumns(table: PgTable): Record<string, ReturnType<typeof getTableColumns>[string]> {
  const columns = getTableColumns(table);
  if (table !== ipos) return columns;
  return Object.fromEntries(
    Object.entries(columns).filter(([key]) => !(RETIRED_IPO_COLUMNS as readonly string[]).includes(key)),
  );
}

export function retiredColumnsIn(table: PgTable, fields: Record<string, unknown>): string[] {
  if (table !== ipos) return [];
  return Object.keys(fields).filter((key) => (RETIRED_IPO_COLUMNS as readonly string[]).includes(key));
}
