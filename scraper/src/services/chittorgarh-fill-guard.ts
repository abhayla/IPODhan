/**
 * A fill decides on one read and writes later (R-PR2166 W3): inside the write transaction the rows are locked, read
 * again, and nothing is written when they differ from what the decision saw.
 */
import { sql } from 'drizzle-orm';

const ordered = (value: unknown): unknown => {
  if (value instanceof Map || value instanceof Set) return ordered([...value]);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(ordered).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, ordered((value as Record<string, unknown>)[k])]));
  }
  return value;
};

/** The same stored rows give the same text, whatever order the database returned them in. */
export const storedFingerprint = (stored: unknown): string => JSON.stringify(ordered(stored));

/** `tables` are child tables keyed by `ipo_id`. The `ipos` row first: every admin-hold write takes it first too. */
export async function lockStoredRows(
  tx: { execute(query: ReturnType<typeof sql>): Promise<unknown> },
  ipoId: string,
  tables: readonly string[]
): Promise<void> {
  await tx.execute(sql`select id from ipos where id = ${ipoId}::uuid for update`);
  for (const table of tables) await tx.execute(sql`select 1 from ${sql.identifier(table)} where ipo_id = ${ipoId}::uuid for update`);
}
