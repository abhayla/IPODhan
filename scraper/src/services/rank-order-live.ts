/**
 * The live side of the owner's source order (D26-D30, D63): reads the switch, the IPO's rule-set inputs and the
 * rank table, and asks the one shared decider. Nothing here runs while ENABLE_RANK_TABLE_ORDER is off.
 */
import { sql } from 'drizzle-orm';
import { db } from '@ipodhan/shared';
import {
  createDbRankRulesLoader,
  decideByOrder,
  HOLDING_DOCUMENT_TYPES,
  isHeldField,
  orderPlanSources,
  priceBandFailsCheck,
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
  /** What the newest filed offer document (RHP, corrigendum, addendum) read for an ipos field; null = nothing. */
  loadFiledDocumentValue?: (ipoId: string, field: string) => Promise<string | null>;
}

export async function loadFiledDocumentValue(ipoId: string, field: string): Promise<string | null> {
  const camel = field.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
  const res = (await db.execute(sql`
    SELECT r.value FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
     WHERE d.ipo_id = ${ipoId}::uuid AND d.is_active AND d.type::text IN (${sql.join(HOLDING_DOCUMENT_TYPES.map((t) => sql`${t}`), sql`, `)})
       AND r.table_name = 'ipos' AND r.row_key = '' AND r.field_name = ${camel} AND r.value IS NOT NULL
     ORDER BY COALESCE(d.filing_date, d.uploaded_at::date) DESC, d.uploaded_at DESC, r.created_at DESC LIMIT 1`)) as unknown as { rows?: { value: string }[] } | { value: string }[];
  return (Array.isArray(res) ? res : (res.rows ?? []))[0]?.value ?? null;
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
  loadFiledDocumentValue,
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
    /** The offered value: an exchange figure is checked against the filed document on record. */
    incomingValue?: unknown;
  },
  deps: RankOrderDeps = liveRankOrderDeps,
  env: Record<string, string | undefined> = process.env,
): Promise<OwnersOrderJudgement> {
  const mode = rankOrderMode(env);
  if (mode === 'off') return { mode };
  try {
    const [snapshot, ctx] = [await deps.loadRules(), await deps.loadContext(input.ipoId)];
    const hold = rankOrderHoldEnabled(env);
    // Every held field is a number (price, lot, face value), so "10" and "10.00" agree.
    let filedDocumentDisagrees = false;
    const exchange = input.incomingSource === 'NSE' || input.incomingSource === 'BSE';
    if (hold && exchange && input.existingSource === 'DRHP' && isHeldField(input.fieldName) && input.incomingValue != null) {
      const filed = await deps.loadFiledDocumentValue?.(input.ipoId, input.fieldName);
      filedDocumentDisagrees = filed != null && Number(filed) !== Number(input.incomingValue);
    }
    const verdict = decideByOrder({
      snapshot,
      ctx,
      field: input.fieldName,
      existing: { source: input.existingSource, docType: input.existingDocType },
      incoming: { source: input.incomingSource, docType: input.incomingDocType },
      holdExchangeAgainstDocument: hold,
      filedDocumentDisagrees,
    });
    return { mode, verdict };
  } catch (error) {
    const unavailable = error instanceof Error ? error.message : String(error);
    logger.error({ ipoId: input.ipoId, field: input.fieldName, cause: unavailable }, '[rank-order] cannot decide; keeping the shown value');
    return { mode, unavailable };
  }
}

/**
 * The order the field-by-field walk asks a field's sources in (D63). Changed only when the switch is on; report
 * compares the answers afterwards (reportWalkValues). Done at walk time, so switching off needs no plan rewrite.
 */
export async function orderWalkRanks<T extends string>(
  input: { ipoId: string; fieldName: string; ranks: readonly T[] },
  deps: RankOrderDeps = liveRankOrderDeps,
  env: Record<string, string | undefined> = process.env,
): Promise<T[]> {
  const asIs = [...input.ranks];
  // Report mode asks in the manifest order; reportWalkValues compares the answers afterwards.
  if (rankOrderMode(env) !== 'on') return asIs;
  try {
    const [snapshot, ctx] = [await deps.loadRules(), await deps.loadContext(input.ipoId)];
    return orderPlanSources(snapshot, ctx, input.fieldName, asIs) as T[];
  } catch (error) {
    logger.error({ ipoId: input.ipoId, field: input.fieldName, cause: error instanceof Error ? error.message : String(error) }, '[rank-order] cannot order the walk; keeping the manifest order');
  }
  return asIs;
}

/** "10", "10.00" and 10 are one value; anything else is compared as written. */
function comparable(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : JSON.stringify(value ?? null);
  return text !== '' && Number.isFinite(Number(text)) ? String(Number(text)) : text;
}

/**
 * Report mode only: every ranked source has answered, so name the value the owner's order would take when it differs
 * from the one the current order takes. These are the answers before the write checks. Logs, never writes.
 */
export async function reportWalkValues(
  input: { ipoId: string; table: string; fieldName: string; supplied: readonly { source: string; value: unknown }[] },
  deps: RankOrderDeps = liveRankOrderDeps,
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  const shown = input.supplied[0];
  if (rankOrderMode(env) !== 'report' || !shown) return;
  if (input.supplied.every((a) => comparable(a.value) === comparable(shown.value))) return;
  try {
    const [snapshot, ctx] = [await deps.loadRules(), await deps.loadContext(input.ipoId)];
    const [first] = orderPlanSources(snapshot, ctx, input.fieldName, input.supplied.map((a) => a.source));
    const taken = input.supplied.find((a) => a.source === first);
    if (!taken || comparable(taken.value) === comparable(shown.value)) return;
    const brief = (a: { source: string; value: unknown }) => ({ source: a.source, value: comparable(a.value).slice(0, 200) });
    logger.info(
      { ipoId: input.ipoId, field: `${input.table}.${input.fieldName}`, shown: brief(shown), ownersOrder: brief(taken), answers: input.supplied.map(brief) },
      '[rank-order report] the owner\'s walk order would store another value (nothing changed)'
    );
  } catch (error) {
    logger.error({ ipoId: input.ipoId, field: input.fieldName, cause: error instanceof Error ? error.message : String(error) }, '[rank-order] cannot compare the walk answers');
  }
}

/**
 * For a writer that stores a document's columns without the merge step (ipo_details): the columns whose stored
 * exchange value outranks this document under the owner's order. Empty unless the switch is on.
 */
export async function columnsTheOwnersOrderKeeps(
  input: {
    ipoId: string;
    columns: readonly string[];
    incomingDocType: string;
    priorOf: (column: string) => Promise<{ source?: unknown } | null | undefined>;
  },
  deps: RankOrderDeps = liveRankOrderDeps,
  env: Record<string, string | undefined> = process.env,
): Promise<string[]> {
  const mode = rankOrderMode(env);
  if (mode === 'off') return [];
  const kept: string[] = [];
  for (const column of input.columns) {
    let source: string;
    try {
      source = String((await input.priorOf(column))?.source ?? '');
    } catch (error) {
      // Who wrote the stored value cannot be read: it is kept, never guessed over.
      logger.error({ ipoId: input.ipoId, field: column, cause: error instanceof Error ? error.message : String(error) }, '[rank-order] cannot read the stored source; keeping the shown value');
      if (mode === 'on') kept.push(column);
      continue;
    }
    if (source !== 'NSE' && source !== 'BSE') continue;
    const judged = await judgeByOwnersOrder(
      { ipoId: input.ipoId, fieldName: column, existingSource: source, incomingSource: 'DRHP', incomingDocType: input.incomingDocType },
      deps,
      env,
    );
    const keeps = 'unavailable' in judged || ('verdict' in judged && judged.verdict?.winner === 'EXISTING');
    if (!keeps) continue;
    if (mode === 'on') kept.push(column);
    else logger.info({ ipoId: input.ipoId, field: column, stored: source, document: input.incomingDocType }, '[rank-order report] a document would not replace this exchange value');
  }
  return kept;
}

/**
 * D202: a document that ranks above the website that wrote a cover value replaces it. Only with the switch on;
 * a value another document wrote is left to the document-order rules (A13).
 */
export async function ownersOrderPrefersDocument(
  input: { ipoId: string; column: string; incomingDocType: string; priorOf: () => Promise<{ source?: unknown } | null | undefined> },
  deps: RankOrderDeps = liveRankOrderDeps,
  env: Record<string, string | undefined> = process.env,
): Promise<boolean> {
  if (rankOrderMode(env) !== 'on') return false;
  try {
    const source = String((await input.priorOf())?.source ?? '');
    if (!source || source === 'DRHP') return false;
    const judged = await judgeByOwnersOrder(
      { ipoId: input.ipoId, fieldName: input.column, existingSource: source, incomingSource: 'DRHP', incomingDocType: input.incomingDocType },
      deps,
      env,
    );
    return 'verdict' in judged && judged.verdict?.winner === 'INCOMING';
  } catch (error) {
    logger.error({ ipoId: input.ipoId, field: input.column, cause: error instanceof Error ? error.message : String(error) }, '[rank-order] cannot read the stored source; keeping the shown value');
    return false;
  }
}

/**
 * D14, D202 for the field-by-field walk: an answer that cannot be true beside what is stored is a failed check, so
 * the next source in the order is asked. A band end is judged against the other end, a refund or credit date
 * against the close date.
 */
export function failingWalkAnswer(
  fieldName: string,
  value: unknown,
  stored: { floor?: unknown; cap?: unknown; closeDate?: unknown },
): string | null {
  const name = fieldName.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  if (name === 'price_range_min' && priceBandFailsCheck(value, stored.cap)) return 'the floor does not fit the stored cap';
  if (name === 'price_range_max' && priceBandFailsCheck(stored.floor, value)) return 'the cap does not fit the stored floor';
  const close = String(stored.closeDate ?? '').slice(0, 10);
  if ((name === 'initiation_of_refunds_date' || name === 'credit_of_shares_date') && close && String(value).slice(0, 10) <= close) {
    return 'the date is on or before the close date';
  }
  return null;
}

export function checkingFetchers<F extends (...args: any[]) => Promise<any>>(
  dbx: { execute: (q: any) => Promise<any> },
  fetchers: Record<string, F>,
  env: Record<string, string | undefined> = process.env,
): Record<string, F> {
  return Object.fromEntries(Object.entries(fetchers).map(([source, fetch]) => [source, (async (...args: Parameters<F>) => {
    const answer = await fetch(...args);
    if (rankOrderMode(env) !== 'on' || answer?.outcome !== 'SUPPLIED' || answer.credited) return answer;
    const [ipoId, , , fieldName] = args as unknown as string[];
    if (!/price_?[rR]ange|refunds|credit_?[oO]f/.test(fieldName)) return answer;
    const storedRow = async (): Promise<Record<string, unknown>> => {
      const res = await dbx.execute(sql`SELECT price_range_min AS floor, price_range_max AS cap, close_date::text AS "closeDate" FROM ipos WHERE id = ${ipoId}`);
      return (Array.isArray(res) ? res : res.rows)?.[0] ?? {};
    };
    // A revised band moves both ends, so one source answer states both (D203); they are written together.
    const end = /price_?range_?(min|max)/i.exec(fieldName)?.[1].toLowerCase();
    let pairedBandValue: unknown;
    if (end) {
      const otherName = fieldName.replace(/(min|max)$/i, (m) => ({ min: 'max', Min: 'Max', max: 'min', Max: 'Min' })[m] ?? m);
      const otherArgs = args.map((a, i) => (i === 3 ? otherName : a)) as Parameters<F>;
      const other = await fetch(...otherArgs);
      if (other?.outcome !== 'SUPPLIED') return { outcome: 'CHECK_FAILED', reason: 'the source states only one end of the band', value: answer.value };
      pairedBandValue = other.value;
      // A credited end is the value already stored, so the answer states that one.
      if (other.credited) pairedBandValue = (await storedRow())[end === 'min' ? 'cap' : 'floor'];
    }
    const paired = end ? { ...answer, pairedBandValue } : answer;
    // The document reader checks its own values.
    if (source === 'DOC') return paired;
    const stored = await storedRow();
    if (end) stored[end === 'min' ? 'cap' : 'floor'] = pairedBandValue;
    const reason = failingWalkAnswer(fieldName, answer.value, stored);
    return reason ? { outcome: 'CHECK_FAILED', reason, value: answer.value } : paired;
  }) as F]));
}
