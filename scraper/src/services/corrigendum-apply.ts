/**
 * Puts what a correction notice says into the stored rows (OD-332). The hold on NEW writes from the
 * older filing lives in unchecked-corrigendum.ts; this handles values ALREADY stored.
 *
 * `planCorrections` is pure; `applyCorrections` reads the rows, writes the plan and logs every old value.
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import { lockAndReadListOwnership } from '@ipodhan/shared/services/admin-list-hold';
import { CORRECTION_HELD } from '@ipodhan/shared/utils/conflict-reasons';
import logger from '../utils/logger.js';
import { financialStatementsRowKey, ipoValuationRowKey } from './child-row-keys.js';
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
  ipo: StoredRow | null;
  details: StoredRow | null;
  valuations: StoredRow[];
  reservation: StoredRow[];
  financialData: StoredRow | null;
  statements: StoredRow[];
}

export type FigureTable =
  | 'ipos'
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
  old: number | null;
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
/**
 * An amount agrees with the corrected filing when it is the corrected calculation at the precision it is
 * stored (18.80 crore for 25,07,200 x 75), and no closer to the superseded one.
 */
const agrees = (old: number, corrected: number, superseded: number | null): boolean =>
  Math.abs(old - corrected) <= corrected * 0.001 &&
  (superseded === null || Math.abs(old - corrected) <= Math.abs(old - superseded));
/** Rupees or crore: what a market capitalisation column may hold. */
const AMOUNT_UNITS = [1, 1e7];
/** The notice prints lakhs or millions; the column may hold crore. */
const UNIT_SCALES = [0.01, 0.1, 1];

export function planCorrections(
  verdict: NoticeVerdict,
  stored: StoredFigures,
  mode: CorrectionMode
): Change[] {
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
    const known = proposed ?? null;
    if (old === null) return;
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
  // "No offer for sale" must be shown, not assumed: an explicit zero, or the fresh amount IS the issue size.
  const ofsIssue = num(stored.details?.ofsIssue);
  const freshMoney = num(stored.details?.freshIssue);
  const size = num(stored.ipo?.issueSize);
  const freshOnly =
    stored.valuations.every((v) => !num(v.ofsShares)) &&
    (ofsIssue === 0 ||
      (ofsIssue === null && freshMoney !== null && size !== null && Math.abs(freshMoney - size) <= size * 0.005));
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
    // With no proof either way about an offer for sale, a count equal to the corrected total still agrees.
    const unsold = !num(v.ofsShares) && !ofsIssue;
    for (const [column, fresh, whole] of [
      ['freshSharesAtFloor', freshFloor, totalFloor],
      ['freshSharesAtCap', freshCap, totalCap],
      ['sharesAtFloor', freshFloor, totalFloor],
      ['sharesAtCap', freshCap, totalCap],
    ] as const) {
      if (fresh === undefined && unsold && num(v[column]) === whole) continue;
      put('ipo_valuation', v, column, fresh, offer);
    }
    if (values.ofsShares !== undefined) put('ipo_valuation', v, 'ofsShares', values.ofsShares, offer);
    for (const column of ['mcapAtFloor', 'mcapAtCap']) {
      const mcap = num(v[column]);
      if (mcap === null || !offer) continue;
      // Floor and cap have their own share counts.
      const at = column.slice('mcap'.length);
      const oldFresh = num(v[`freshShares${at}`]) ?? num(v[`shares${at}`]);
      const newFresh = at === 'AtFloor' ? freshFloor : freshCap;
      let scaled: number | null = null;
      if (pre !== null && newFresh !== undefined) {
        const price = num(v[`price${at.slice('At'.length)}`]);
        const already =
          price !== null &&
          AMOUNT_UNITS.some((unit) =>
            agrees(mcap, ((pre + newFresh) * price) / unit, oldPost === null ? null : (oldPost * price) / unit)
          );
        if (already) continue;
        if (oldFresh !== null) scaled = round2((mcap * (pre + newFresh)) / (pre + oldFresh));
      }
      put('ipo_valuation', v, column, scaled, true, true);
    }
  }

  put('ipo_details', stored.details, 'sharesPostIssue', post, offer, true);
  const cap = num(stored.valuations[0]?.priceCap) ?? num(stored.ipo?.priceRangeMax);

  // A notice can strike out the market maker count and leave the offer as it was (Harit). The stored count
  // stands when it is exactly the offer's shares less the categories.
  const offerShares = total ?? (!offer && freshOnly && pre !== null && oldPost !== null ? oldPost - pre : undefined);
  const categories = ['qibSharesOffered', 'niiSharesOffered', 'retailSharesOffered'].map((c) => num(stored.details?.[c]));
  const extra = (num(stored.details?.employeeSharesOffered) ?? 0) + (num(stored.details?.anchorSharesOffered) ?? 0);
  const marketMaker = num(stored.details?.marketMakerShares);
  const addsUp =
    values.marketMakerShares === undefined &&
    offerShares !== undefined &&
    categories.every((c) => c !== null) &&
    offerShares - (categories as number[]).reduce((sum, c) => sum + c, extra) === marketMaker;
  if (!addsUp) {
    put('ipo_details', stored.details, 'marketMakerShares', values.marketMakerShares, topics.has('market_maker'));
  }

  // Money moves only when it was the old share count times the cap price: then it scales with the count.
  const money = (table: FigureTable, row: StoredRow | null, column: string, was: number | null, now: number | undefined) => {
    const old = num(row?.[column]);
    if (old === null || !offer || !cap) return;
    if (now !== undefined && agrees(old, now * cap, was === null ? null : was * cap)) return;
    let next: number | null = null;
    if (was !== null) {
      // A figure that is not the old count times the price came from elsewhere (the exchange).
      if (Math.abs(old - was * cap) > old * 0.005) return;
      if (now !== undefined) next = round2((old * now) / was);
    } else if (now !== undefined) {
      next = round2(now * cap);
    }
    put(table, row, column, next, true, true);
  };
  const first = stored.valuations[0];
  const oldFresh = num(first?.freshSharesAtCap) ?? num(first?.sharesAtCap);
  const oldTotal = num(first?.totalSharesAtCap) ?? (freshOnly ? oldFresh : null);
  money('ipo_details', stored.details, 'freshIssue', oldFresh, freshCap);
  money('ipos', stored.ipo, 'issueSize', oldTotal, totalCap);

  // A reservation row is changed only on a proven figure: they also come from the exchange, which
  // publishes the corrected ones.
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
    ipo: (await all(sql`SELECT id, issue_size, price_range_max, '' AS key FROM ipos WHERE id = ${id}`))[0] ?? null,
    details: (await all(sql`SELECT *, '' AS key FROM ipo_details WHERE ipo_id = ${id}`))[0] ?? null,
    // Row keys are the admin's (child-row-keys.ts), so a row hold matches.
    valuations: (await all(sql`SELECT * FROM ipo_valuation WHERE ipo_id = ${id}`)).map((r) => ({
      ...r,
      key: ipoValuationRowKey(r.pricingEvent as string) ?? '',
    })),
    reservation: await all(sql`SELECT *, category AS key FROM ipo_reservation WHERE ipo_id = ${id}`),
    financialData: (await all(sql`SELECT *, '' AS key FROM financial_data WHERE ipo_id = ${id}`))[0] ?? null,
    statements: (await all(sql`SELECT * FROM financial_statements WHERE ipo_id = ${id}`)).map((r) => ({
      ...r,
      key: financialStatementsRowKey(Number(r.fiscalYear), r.basis as string) ?? '',
    })),
  };
}

type ApplyDb = NoticeDb & { transaction<T>(run: (tx: NoticeDb) => Promise<T>): Promise<T> };

/** Returns the changes written. Safe to run after every filing pass: a corrected row plans no change. */
export async function applyCorrections(
  db: ApplyDb,
  ipoId: string,
  mode: CorrectionMode = CORRECTION_APPLY_MODE
): Promise<Change[]> {
  const notices = await loadCountingNotices(db, ipoId);
  const read = notices.filter((n) => n.pages.length > 0);
  if (read.length === 0) return [];

  const [price] = await rows(db, sql`SELECT price_range_min, price_range_max FROM ipos WHERE id = ${ipoId}::uuid`);
  const band = { floor: num(price?.price_range_min), cap: num(price?.price_range_max) };
  const verdict = combineVerdicts(read.map((n) => readNotice(n.pages, band)));
  const notice = read[read.length - 1];
  const documentId = notice.id;
  const exchange = /bseindia/i.test(notice.url ?? '') ? 'BSE' : 'NSE';

  // What this step replaced before, under any notice: the figures the older filing printed.
  const replaced = new Map<string, string[]>();
  for (const r of await rows(
    db,
    sql`SELECT table_name, evidence->>'rowId' AS row_id, field_name, value1 FROM data_conflicts
         WHERE ipo_id = ${ipoId}::uuid AND evidence->>'origin' = 'CORRIGENDUM' AND evidence ? 'rowId'
         ORDER BY detected_at`
  )) {
    const at = `${r.table_name}|${r.row_id}|${r.field_name}`;
    replaced.set(at, [...(replaced.get(at) ?? []), String(r.value1)]);
  }

  // Plan against the older filing's figures (a blank stands for the one replaced), so that money and
  // other worked-out figures can still be derived, and 'apply' can fill what 'hold' blanked.
  const actual = await loadStored(db, ipoId);
  const basis = structuredClone(actual);
  const current = new Map<string, unknown>();
  const byTable: Array<[FigureTable, StoredRow[]]> = [
    ['ipos', basis.ipo ? [basis.ipo] : []],
    ['ipo_details', basis.details ? [basis.details] : []],
    ['ipo_valuation', basis.valuations],
    ['ipo_reservation', basis.reservation],
    ['financial_data', basis.financialData ? [basis.financialData] : []],
    ['financial_statements', basis.statements],
  ];
  for (const [table, list] of byTable) {
    for (const row of list) {
      for (const column of Object.keys(row)) {
        const at = `${table}|${row.id}|${column}`;
        const before = replaced.get(at);
        if (!before) continue;
        current.set(at, row[column]);
        if (row[column] === null) row[column] = before[before.length - 1];
      }
    }
  }

  const planned = planCorrections(verdict, basis, mode).flatMap((c): Change[] => {
    const at = `${c.table}|${c.rowId}|${c.column}`;
    const before = replaced.get(at);
    if (!before) return [c];
    const now = num(current.get(at));
    // Blank: fill it if there is a value to write. A figure that is not one we replaced is someone's newer one.
    if (now === null) return c.value === null ? [] : [{ ...c, old: null }];
    return before.includes(String(now)) ? [{ ...c, old: now }] : [];
  });

  const changes: Change[] = [];
  const applied = mode === 'apply';
  for (const change of planned) {
    // One transaction per figure: the admin's lock is held from the check to the write.
    const written = await db.transaction(async (tx) => {
      // An admin's lock, hide, field hold or list ownership always wins.
      const singleton = change.table === 'ipos' || change.table === 'ipo_details' || change.table === 'financial_data';
      const holdTable = protectionTableName(change.table, singleton ? '' : change.rowKey);
      const hold = (await lockAndReadFieldHolds(tx as never, [ipoId], holdTable)).get(ipoId);
      if (!hold || hold.writeBlocked || hold.hidden || hold.protectedFields.has(change.column)) return false;
      if (change.table === 'financial_statements') {
        if ((await lockAndReadListOwnership(tx as never, ipoId, 'financial_statements')).owned) return false;
      }

      // Logged first, so the old value survives a failed update.
      if (change.old !== null) {
        const key = createHash('sha256')
          .update(`${documentId}|${change.table}|${change.rowId}|${change.column}|${change.old}`)
          .digest('hex');
        await tx.execute(sql`
          INSERT INTO data_conflicts
            (ipo_id, table_name, row_key, field_name, source1, value1, source2, value2,
             severity, document_id, suggestion_key, evidence, resolved_at, resolved_by, resolution_reason)
          VALUES (${ipoId}::uuid, ${change.table}, ${change.rowKey}, ${change.column}, 'DRHP', ${String(change.old)},
             ${exchange}, ${change.proposed === null ? 'not readable in the notice' : String(change.proposed)},
             'WARNING', ${documentId}::uuid, ${key},
             ${JSON.stringify({ origin: 'CORRIGENDUM', derived: change.derived, mode, rowId: change.rowId })}::jsonb,
             ${applied ? sql`(now() AT TIME ZONE 'UTC')` : null}, ${applied ? 'SYSTEM' : null},
             ${applied ? 'CORRIGENDUM' : CORRECTION_HELD})
          ON CONFLICT (suggestion_key) DO NOTHING`);
      }
      await tx.execute(sql`
        UPDATE ${sql.identifier(change.table)}
           SET ${sql.identifier(snake(change.column))} = ${change.value}${
             change.table === 'financial_data' ? sql`` : sql`, updated_at = (now() AT TIME ZONE 'UTC')`
           }
         WHERE id = ${change.rowId}::uuid`);
      return true;
    });
    if (!written) {
      logger.info({ ipoId, documentId, ...change }, '[OD-332] figure held by an admin; left as it is');
      continue;
    }
    logger.warn({ ipoId, documentId, ...change }, '[OD-332] stored figure replaced after a correction notice');
    changes.push(change);
  }
  return changes;
}
