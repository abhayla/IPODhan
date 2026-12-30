/**
 * Marks the caller's transaction as an admin save, so the database guard (admin_lock_guard) lets it
 * change locked values. The value is this transaction's own id: it cannot be copied into another
 * transaction or left behind on a pooled connection.
 */
import { sql, type SQL } from 'drizzle-orm';

export async function markAdminTransaction(tx: { execute(query: SQL): Promise<unknown> }): Promise<void> {
  await tx.execute(sql`SELECT set_config('ipodhan.admin_txn', txid_current()::text, true)`);
}
