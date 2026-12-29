/**
 * Requirement 1.29 (Workflow 1): a current price an admin holds is the one readers see. The trackers read
 * `listing_performance` exchange quotes, so the hold is attached to each row and `servedCurrentQuotes`
 * prefers it. A hold on the price or on its time keeps both. `ipos.currentPrice` wins over a held exchange quote.
 */
import { sql } from 'drizzle-orm';
import type { HeldCurrentPrice } from '../utils/current-quote';
import type { HoldExecutor } from './field-hold';

interface HeldRow {
  ipo_id: string;
  table_name: string;
  field_name: string;
  current_price: string | null;
  current_price_updated_at: string | null;
  nse: string | null;
  nse_at: string | null;
  bse: string | null;
  bse_at: string | null;
  headline: string | null;
  issue_price: string | null;
}

export async function loadHeldCurrentPrices(db: HoldExecutor, ipoIds: readonly string[]): Promise<Map<string, HeldCurrentPrice>> {
  const held = new Map<string, HeldCurrentPrice>();
  const ids = [...new Set(ipoIds)].filter(Boolean);
  if (ids.length === 0) return held;
  const idList = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
  const { rows } = await db.execute(sql`
    SELECT p.ipo_id, p.table_name, p.field_name, i.current_price::text, i.current_price_updated_at::text,
      lp.current_price_nse::text AS nse, lp.current_price_nse_as_of::text AS nse_at,
      lp.current_price_bse::text AS bse, lp.current_price_bse_as_of::text AS bse_at,
      lp.current_price::text AS headline, lp.issue_price::text
    FROM field_protection_metadata p
    JOIN ipos i ON i.id = p.ipo_id
    LEFT JOIN listing_performance lp ON lp.ipo_id = p.ipo_id
    WHERE p.ipo_id IN (${idList}) AND p.is_protected = true
      AND ((p.table_name = 'ipos' AND p.field_name IN ('currentPrice', 'currentPriceUpdatedAt'))
        OR (p.table_name = 'listing_performance'
          AND p.field_name IN ('currentPrice', 'currentPriceNse', 'currentPriceNseAsOf', 'currentPriceBse', 'currentPriceBseAsOf')))`);

  const byIpo = new Map<string, HeldRow[]>();
  for (const r of rows as HeldRow[]) byIpo.set(r.ipo_id, [...(byIpo.get(r.ipo_id) ?? []), r]);
  for (const [ipoId, holds] of byIpo) {
    const [row] = holds;
    const on = (table: string, ...fields: string[]) => holds.some((h) => h.table_name === table && fields.includes(h.field_name));
    const picked = on('ipos', 'currentPrice', 'currentPriceUpdatedAt')
      ? { price: row.current_price, asOf: row.current_price_updated_at }
      : on('listing_performance', 'currentPriceNse', 'currentPriceNseAsOf')
        ? { price: row.nse, asOf: row.nse_at }
        : on('listing_performance', 'currentPriceBse', 'currentPriceBseAsOf')
          ? { price: row.bse, asOf: row.bse_at }
          : { price: row.headline, asOf: null };
    held.set(ipoId, { ...picked, issuePrice: row.issue_price });
  }
  return held;
}

/** The rows with `heldPrice` set on those whose current price an admin holds; other rows are returned as they are. */
export async function attachHeldCurrentPrices<T extends object>(
  db: HoldExecutor,
  rows: readonly T[],
  ipoIdOf: (row: T) => string | null | undefined
): Promise<Array<T & { heldPrice?: HeldCurrentPrice }>> {
  const held = await loadHeldCurrentPrices(db, rows.map((r) => ipoIdOf(r) ?? ''));
  return rows.map((row) => {
    const heldPrice = held.get(ipoIdOf(row) ?? '');
    return heldPrice ? { ...row, heldPrice } : row;
  });
}
