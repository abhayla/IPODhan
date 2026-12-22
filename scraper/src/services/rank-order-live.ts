/**
 * The live side of the owner's source order (D26-D30, D63): reads the switch, the IPO's rule-set inputs and the
 * rank table, and asks the one shared decider. Nothing here runs while ENABLE_RANK_TABLE_ORDER is off.
 */
import { sql } from 'drizzle-orm';
import { db } from '@ipodhan/shared';
import {
  createDbRankRulesLoader,
  decideByOrder,
  rankOrderHoldEnabled,
  rankOrderMode,
  type OrderContext,
  type OrderVerdict,
  type RankOrderMode,
  type RankRulesSnapshot,
} from '@ipodhan/shared/write-path';
import { logger } from '../utils/logger.js';

export interface RankOrderDeps {
  loadContext: (ipoId: string) => Promise<OrderContext>;
  loadRules: () => Promise<RankRulesSnapshot>;
}

export async function loadOrderContext(ipoId: string): Promise<OrderContext> {
  const res = (await db.execute(sql`
    SELECT i.segment, i.listing_exchanges AS "listingExchanges", d.designated_exchange AS "designatedExchange", d.issue_type::text AS "issueType"
      FROM ipos i LEFT JOIN ipo_details d ON d.ipo_id = i.id
     WHERE i.id = ${ipoId}::uuid`)) as unknown as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
  const row = (Array.isArray(res) ? res : (res.rows ?? []))[0] ?? {};
  return {
    segment: (row.segment as OrderContext['segment']) ?? null,
    listingExchanges: (row.listingExchanges as string[] | null) ?? null,
    designatedExchange: (row.designatedExchange as string | null) ?? null,
    bookBuilt: row.issueType === 'BOOK_BUILDING',
  };
}

export const liveRankOrderDeps: RankOrderDeps = {
  loadContext: loadOrderContext,
  loadRules: () => createDbRankRulesLoader(db as never).load(),
};

export type OwnersOrderJudgement =
  | { mode: 'off' }
  | { mode: Exclude<RankOrderMode, 'off'>; verdict: OrderVerdict | null }
  /** The table or the IPO could not be read: in `on` mode the caller keeps the shown value. */
  | { mode: Exclude<RankOrderMode, 'off'>; unavailable: string };

export async function judgeByOwnersOrder(
  input: {
    ipoId: string;
    fieldName: string;
    existingSource: string;
    existingDocType?: string | null;
    incomingSource: string;
    incomingDocType?: string | null;
  },
  deps: RankOrderDeps = liveRankOrderDeps,
  env: Record<string, string | undefined> = process.env,
): Promise<OwnersOrderJudgement> {
  const mode = rankOrderMode(env);
  if (mode === 'off') return { mode };
  try {
    const [snapshot, ctx] = [await deps.loadRules(), await deps.loadContext(input.ipoId)];
    const verdict = decideByOrder({
      snapshot,
      ctx,
      field: input.fieldName,
      existing: { source: input.existingSource, docType: input.existingDocType },
      incoming: { source: input.incomingSource, docType: input.incomingDocType },
      holdExchangeAgainstDocument: rankOrderHoldEnabled(env),
    });
    return { mode, verdict };
  } catch (error) {
    const unavailable = error instanceof Error ? error.message : String(error);
    logger.error({ ipoId: input.ipoId, field: input.fieldName, cause: unavailable }, '[rank-order] cannot decide; keeping the shown value');
    return { mode, unavailable };
  }
}
