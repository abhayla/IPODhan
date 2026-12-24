/**
 * Puts what a correction notice says into the stored rows (OD-332). The hold on NEW writes from the
 * older filing lives in unchecked-corrigendum.ts; this handles values ALREADY stored.
 *
 * `planCorrections` is pure; `applyCorrections` reads the rows, writes the plan and logs every old value.
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import logger from '../utils/logger.js';
import { combineVerdicts, readNotice, type NoticeVerdict } from './corrigendum-verdict.js';
import { loadCountingNotices, type NoticeDb } from './unchecked-corrigendum.js';

/**
 * The one switch (OD-332). 'apply': write the corrected value. 'hold': blank the old value and queue
 * it for admin review, as OD-90 did. Stays 'hold' until the owner has seen the change.
 */
export type CorrectionMode = 'apply' | 'hold';
export const CORRECTION_APPLY_MODE: CorrectionMode = 'hold';

export type StoredRow = { id: string; key: string } & Record<string, unknown>;

export interface StoredFigures {
  details: StoredRow | null;
  valuations: StoredRow[];
  reservation: StoredRow[];
  financialData: StoredRow | null;
  statements: StoredRow[];
}

export type FigureTable =
  | 'ipo_details'
  | 'ipo_valuation'
  | 'ipo_reservation'
  | 'financial_data'
  | 'financial_statements';

export interface Change {
  table: FigureTable;
  rowId: string;
  rowKey: string;
  column: string;
  old: number;
  /** null = blank the old figure. */
  value: number | null;
  /** What the notice (or the sum of two proven figures) says, even when the value written is blank. */
  proposed: number | null;
  /** True when worked out from the correction rather than printed by it. */
  derived: boolean;
}

const num = (raw: unknown): number | null => (raw === null || raw === undefined || raw === '' ? null : Number(raw));
const round2 = (n: number): number => Math.round(n * 100) / 100;
const close = (a: number, b: number): boolean => Math.abs(a - b) < 0.006;
/** The notice prints lakhs or millions; the column may hold crore. */
const UNIT_SCALES = [0.01, 0.1, 1];

export function planCorrections(verdict: NoticeVerdict, stored: StoredFigures, mode: CorrectionMode): Change[] {
  const changes: Change[] = [];
  const { topics, values } = verdict;

  const put = (
    table: FigureTable,
    row: StoredRow | null,
    column: string,
    proposed: number | null | undefined,
    touched: boolean,
    derived = false
  ): void => {
    if (!row) return;
    const old = num(row[column]);
    if (old === null) return;
    const known = proposed ?? null;
    if (known === null && !touched) return;
    if (known !== null && close(known, old)) return;
    changes.push({
      table,
      rowId: row.id,
      rowKey: row.key,
      column,
      old,
      value: mode === 'apply' ? known : null,
      proposed: known,
      derived,
    });
  };

  const offer = topics.has('offer_shares');
  const freshOnly = stored.valuations.every((v) => !num(v.ofsShares));
  const total = values.totalShares;
  const freshCap = values.freshSharesCap ?? (freshOnly ? total : undefined);
  const freshFloor = values.freshSharesFloor ?? (freshOnly ? total : undefined);
  const totalCap = values.totalSharesCap ?? total;
  const totalFloor = values.totalSharesFloor ?? total;

  const pre = num(stored.details?.sharesPreIssue);
  const oldPost = num(stored.details?.sharesPostIssue);
  const post = pre !== null && freshCap !== undefined ? pre + freshCap : null;

  for (const v of stored.valuations) {
    put('ipo_valuation', v, 'totalSharesAtFloor', totalFloor, offer, total !== undefined);
    put('ipo_valuation', v, 'totalSharesAtCap', totalCap, offer, total !== undefined);
    put('ipo_valuation', v, 'freshSharesAtFloor', freshFloor, offer);
    put('ipo_valuation', v, 'freshSharesAtCap', freshCap, offer);
    put('ipo_valuation', v, 'sharesAtFloor', freshFloor, offer);
    put('ipo_valuation', v, 'sharesAtCap', freshCap, offer);
    if (values.ofsShares !== undefined) put('ipo_valuation', v, 'ofsShares', values.ofsShares, offer);
    for (const column of ['mcapAtFloor', 'mcapAtCap']) {
      const mcap = num(v[column]);
      if (mcap === null || !offer) continue;
      const scaled = post !== null && oldPost ? round2((mcap * post) / oldPost) : null;
      put('ipo_valuation', v, column, scaled, true, true);
    }
  }

  put('ipo_details', stored.details, 'sharesPostIssue', post, offer, true);
  put('ipo_details', stored.details, 'marketMakerShares', values.marketMakerShares, topics.has('market_maker'));

  // Fresh issue money moves only when it is the old share count times the cap price.
  const money = num(stored.details?.freshIssue);
  if (money !== null && offer) {
    const sameAsOldShares = stored.valuations.find((v) => {
      const shares = num(v.freshSharesAtCap) ?? num(v.sharesAtCap);
      const cap = num(v.priceCap);
      return shares && cap ? Math.abs(money - shares * cap) <= money * 0.005 : false;
    });
    if (sameAsOldShares && freshCap !== undefined) {
      put('ipo_details', stored.details, 'freshIssue', freshCap * (num(sameAsOldShares.priceCap) as number), true, true);
    }
  }

  // Reservation rows are not blanked: they also come from the exchange, which publishes the corrected ones.
  for (const row of stored.reservation) {
    if (String(row.key).toUpperCase() === 'QIB') put('ipo_reservation', row, 'shares', values.qibShares, false);
  }

  const nw = values.netWorth;
  const netWorthFor = (row: StoredRow | null): number | null => {
    const old = num(row?.netWorth);
    if (old === null || !nw) return null;
    const scale = UNIT_SCALES.find((s) => close(round2(nw.old * s), old));
    return scale === undefined ? null : round2(nw.new * scale);
  };
  for (const row of stored.statements) {
    if (nw && num(row.fiscalYear) === nw.fiscalYear) {
      const corrected = netWorthFor(row);
      if (corrected !== null) put('financial_statements', row, 'netWorth', corrected, false);
    }
  }
  const headline = netWorthFor(stored.financialData);
  if (nw) {
    if (headline !== null) put('financial_data', stored.financialData, 'netWorth', headline, false);
  } else {
    put('financial_data', stored.financialData, 'netWorth', null, topics.has('net_worth'));
  }

  const holding = values.promoterHoldingPost;
  const storedHolding = num(stored.financialData?.promoterHoldingPostIssue);
  if (holding) {
    if (storedHolding !== null && Math.abs(storedHolding - holding.old) <= 0.021) {
      put('financial_data', stored.financialData, 'promoterHoldingPostIssue', holding.new, false);
    }
  } else {
    put('financial_data', stored.financialData, 'promoterHoldingPostIssue', null, topics.has('holding'));
  }

  return changes;
}

const snake = (column: string): string => column.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

async function rows(db: NoticeDb, query: ReturnType<typeof sql>): Promise<Record<string, unknown>[]> {
  const result = await db.execute(query);
  return (Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

const camel = (row: Record<string, unknown>): StoredRow =>
  Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase()), v])
  ) as StoredRow;

async function loadStored(db: NoticeDb, ipoId: string): Promise<StoredFigures> {
  const id = sql`${ipoId}::uuid`;
  const all = async (query: ReturnType<typeof sql>) => (await rows(db, query)).map(camel);
  return {
    details: (await all(sql`SELECT *, '' AS key FROM ipo_details WHERE ipo_id = ${id}`))[0] ?? null,
    valuations: await all(sql`SELECT *, id::text AS key FROM ipo_valuation WHERE ipo_id = ${id}`),
    reservation: await all(sql`SELECT *, category AS key FROM ipo_reservation WHERE ipo_id = ${id}`),
    financialData: (await all(sql`SELECT *, '' AS key FROM financial_data WHERE ipo_id = ${id}`))[0] ?? null,
    statements: await all(sql`SELECT *, fiscal_year::text AS key FROM financial_statements WHERE ipo_id = ${id}`),
  };
}

/** Returns the changes written. Safe to run after every filing pass: a corrected row plans no change. */
export async function applyCorrections(
  db: NoticeDb,
  ipoId: string,
  mode: CorrectionMode = CORRECTION_APPLY_MODE
): Promise<Change[]> {
  const notices = await loadCountingNotices(db, ipoId);
  const read = notices.filter((n) => n.pages.length > 0);
  if (read.length === 0) return [];

  const [price] = await rows(db, sql`SELECT price_range_min, price_range_max FROM ipos WHERE id = ${ipoId}::uuid`);
  const band = { floor: num(price?.price_range_min), cap: num(price?.price_range_max) };
  const verdict = combineVerdicts(read.map((n) => readNotice(n.pages, band)));
  const changes = planCorrections(verdict, await loadStored(db, ipoId), mode);
  const documentId = read[read.length - 1].id;

  for (const change of changes) {
    await db.execute(sql`
      UPDATE ${sql.identifier(change.table)}
         SET ${sql.identifier(snake(change.column))} = ${change.value}${
           change.table === 'financial_data' ? sql`` : sql`, updated_at = (now() AT TIME ZONE 'UTC')`
         }
       WHERE id = ${change.rowId}::uuid`);
    logger.warn({ ipoId, documentId, ...change }, '[OD-332] stored figure replaced after a correction notice');

    const applied = mode === 'apply';
    const key = createHash('sha256')
      .update(`${documentId}|${change.table}|${change.rowId}|${change.column}|${change.old}`)
      .digest('hex');
    await db.execute(sql`
      INSERT INTO data_conflicts
        (ipo_id, table_name, row_key, field_name, source1, value1, source2, value2,
         severity, document_id, suggestion_key, evidence, resolved_at, resolved_by, resolution_reason)
      VALUES (${ipoId}::uuid, ${change.table}, ${change.rowKey}, ${change.column}, 'DRHP', ${String(change.old)},
         'DRHP', ${change.proposed === null ? null : String(change.proposed)}, 'WARNING', ${documentId}::uuid, ${key},
         ${JSON.stringify({ origin: 'CORRIGENDUM', derived: change.derived, mode })}::jsonb,
         ${applied ? sql`(now() AT TIME ZONE 'UTC')` : null}, ${applied ? 'SYSTEM' : null},
         ${applied ? 'CORRIGENDUM' : null})
      ON CONFLICT (suggestion_key) DO NOTHING`);
  }
  return changes;
}
