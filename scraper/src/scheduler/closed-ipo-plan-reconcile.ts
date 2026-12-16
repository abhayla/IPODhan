/**
 * E-j-sector-populated: plant, for every already-resourced LISTED or CLOSED IPO, the plan rows the
 * CURRENT manifest ranks and the IPO does not have yet.
 *
 * WHY: plan rows are planted by the document cycle (live IPOs only) and by `resourceClosedIpo` only when
 * an IPO had no plan at all. `ipos.sector` entered the manifest after most LISTED IPOs were planted, so 376
 * LISTED IPOs hold no sector plan row, the walk never asks Chittorgarh for it, and prod shows 47 of 445
 * sectors (plan-readings run 49852224923). The planting function is the same one both callers use: it
 * inserts missing keys and changes nothing else (field-plan-planting.ts).
 *
 * A row this pass inserts is stamped `next_due_at = now` (UTC): to the closed-IPO candidate query (OD-81 event
 * (4), no new event) it is a plan row that became due after the IPO's last attempt and was not asked since, so
 * the IPO is picked once, inside the nightly cap, and the ordinary walk asks the row. A generated row alone
 * carries no `next_due_at` and never makes an IPO due (OD-179).
 */
import { sql } from 'drizzle-orm';
import { logger } from '../utils/logger.js';

export interface ClosedPlanReconcileDeps {
  db: { execute(q: ReturnType<typeof sql>): Promise<{ rows?: unknown[] } | unknown[]> };
  plantPlan: (ipoId: string) => Promise<{ rowsGenerated: number; inserted: number; updated: number }>;
}

/** Resourced (a closed_ipo_resourcing row exists), visible, LISTED or CLOSED, closed before today. */
export async function listResourcedClosedIpoIds(db: ClosedPlanReconcileDeps['db']): Promise<string[]> {
  const res = await db.execute(sql`
    SELECT i.id::text AS id
      FROM ipos i
      JOIN closed_ipo_resourcing r ON r.ipo_id = i.id
     WHERE i.hidden_at IS NULL
       AND upper(i.status::text) IN ('LISTED', 'CLOSED')
       AND i.close_date < CURRENT_DATE
     ORDER BY i.close_date DESC, i.id
  `);
  const rows = (Array.isArray(res) ? res : (res.rows ?? [])) as { id: string }[];
  return rows.map((r) => r.id);
}

/** Every plan-row key each listed IPO holds BEFORE the planting pass (one query, not one per IPO). */
async function readPlanKeys(db: ClosedPlanReconcileDeps['db'], ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  const res = await db.execute(sql`
    SELECT ipo_id::text AS ipo_id, array_agg(table_name || '|' || row_key || '|' || field_name) AS keys
      FROM ipo_field_plan
     WHERE ipo_id IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})
     GROUP BY ipo_id
  `);
  const rows = (Array.isArray(res) ? res : (res.rows ?? [])) as { ipo_id: string; keys: string[] }[];
  for (const r of rows) out.set(r.ipo_id, r.keys);
  return out;
}

export async function reconcileClosedIpoPlans(
  deps: ClosedPlanReconcileDeps
): Promise<{ ipos: number; inserted: number; failed: number; durationMs: number }> {
  const startedAt = Date.now(); // app-clock-ok: duration for the log line only, never stored
  const ids = await listResourcedClosedIpoIds(deps.db);
  const keysBefore = await readPlanKeys(deps.db, ids);
  let inserted = 0;
  let failed = 0;
  let iposWithNewRows = 0;
  for (const id of ids) {
    try {
      const r = await deps.plantPlan(id);
      if (r.inserted > 0) {
        iposWithNewRows += 1;
        inserted += r.inserted;
        const held = keysBefore.get(id) ?? [];
        // Exactly the rows this pass inserted: keys the IPO did not hold before. The cycle lock is held,
        // so no other writer plants meanwhile.
        await deps.db.execute(sql`
          UPDATE ipo_field_plan
             SET next_due_at = (now() AT TIME ZONE 'UTC')
           WHERE ipo_id = ${id}::uuid AND state = 'PENDING' AND attempts = 0
             AND last_attempt_at IS NULL AND next_due_at IS NULL
             AND ${held.length === 0 ? sql`TRUE` : sql`(table_name || '|' || row_key || '|' || field_name) NOT IN (${sql.join(held.map((k) => sql`${k}`), sql`, `)})`}`);
      }
    } catch (error) {
      failed += 1;
      logger.warn(
        { ipoId: id, error: error instanceof Error ? error.message : String(error) },
        'closed-IPO plan reconcile: plant failed for one IPO (non-fatal)'
      );
    }
  }
  return { ipos: iposWithNewRows, inserted, failed, durationMs: Date.now() - startedAt };
}
