/**
 * The one door that empties an `ipo_details` column for a repair (W8c). The column must be on the allow-list
 * below (never raw input), and every clear is counted by the write gate under the caller's
 * door name, so a repair tool no longer carries its own raw `UPDATE ipo_details` (write ratchet).
 */
import { getTableColumns, sql } from 'drizzle-orm';
import { ipoDetails } from '@ipodhan/shared/db/schema';
import { gateWrite } from '@ipodhan/shared/write-path';
import type { RereadExecutor } from './reread-answer-clear.js';

/** Repair-clearable ipo_details columns: the fresh and OFS legs (lone-leg repair, A16/A11b). */
export const DETAILS_REPAIR_CLEARABLE = ['freshIssue', 'ofsIssue'] as const;

/** Clears one clearable `ipo_details` column. Returns false when the column is not on the map or was already empty. */
export async function clearIpoDetailsColumn(
  tx: RereadExecutor,
  input: { ipoId: string; column: string; door: string; source: string }
): Promise<boolean> {
  const entry = (DETAILS_REPAIR_CLEARABLE as readonly string[]).includes(input.column)
    ? (getTableColumns(ipoDetails) as Record<string, { name: string }>)[input.column]
    : undefined;
  if (!entry) throw new Error(`ipo-details-clear: ipo_details.${input.column} is not a clearable column`);
  // D50: a clear refused by its door (fill-jobs in `enforce`) leaves the stored value, same as "already empty".
  if (gateWrite({ door: input.door, source: input.source, ipoId: input.ipoId, fields: { [input.column]: null } }).refused) return false;
  const res = await tx.execute(sql`
    UPDATE ${sql.identifier('ipo_details')} SET ${sql.identifier(entry.name)} = NULL, updated_at = now()
     WHERE ipo_id = ${input.ipoId}::uuid AND ${sql.identifier(entry.name)} IS NOT NULL
    RETURNING ipo_id`);
  return res.rows.length > 0;
}
