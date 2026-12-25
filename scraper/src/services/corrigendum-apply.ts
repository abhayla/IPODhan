/**
 * Puts what a correction notice says into the stored rows (OD-339). The hold on NEW writes from the
 * older filing lives in unchecked-corrigendum.ts; this handles values ALREADY stored.
 *
 * A stored figure changes only when a notice names it and prints its new value (and, when it prints the
 * old one too, the old one is what we hold). A named figure whose new value cannot be read is blanked,
 * so the page shows it as awaited. Everything else is left as it is and logged.
 *
 * Rule 5: total offer shares = fresh issue shares + offer for sale shares. When a notice changes one of
 * the three, another that no longer agrees is calculated from the other two (recorded as calculated, with
 * its parts), or shown as awaited when a part is missing. A rupee amount still worked from the replaced
 * count is shown as awaited: no amount is calculated.
 * `planCorrections` is pure; `applyCorrections` reads the rows, writes the plan and logs every old value.
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { FieldSourcesRepository, fieldSourceCacheKeys } from '@ipodhan/shared/repositories/field-sources-repository';
import { lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import { lockAndReadListOwnership } from '@ipodhan/shared/services/admin-list-hold';
import { CORRECTION_HELD } from '@ipodhan/shared/utils/conflict-reasons';
import logger from '../utils/logger.js';
import { financialStatementsRowKey, ipoValuationRowKey } from './child-row-keys.js';
import { combineVerdicts, readNotice, type CountField, type NoticeVerdict } from './corrigendum-verdict.js';
import { loadCountingNotices, noticeDate, type NoticeDb } from './unchecked-corrigendum.js';

export type StoredRow = { id: string; key: string } & Record<string, unknown>;

export interface StoredFigures {
  /** `table|column|rowKey` of the offer-for-sale figures whose receipt is a filing. */
  filed: ReadonlySet<string>;
  ipo: StoredRow | null;
  details: StoredRow | null;
  valuations: StoredRow[];
  financialData: StoredRow | null;
  statements: StoredRow[];
}

export type FigureTable = 'ipos' | 'ipo_details' | 'ipo_valuation' | 'financial_data' | 'financial_statements';

export interface Change {
  table: FigureTable;
  rowId: string;
  rowKey: string;
  column: string;
  old: number | null;
  /** null = the figure is awaited: the notice replaced it and its new value cannot be read. */
  value: number | null;
  /** Set when the value is not printed by the notice but follows from two parts (rule 5). */
  calculated?: Calculation;
}

export interface Calculation {
  formula: 'total = fresh + offer for sale' | 'fresh = total - offer for sale';
  parts: Record<string, { value: number; from: 'correction notice' | 'filing' }>;
}

const num = (raw: unknown): number | null => (raw === null || raw === undefined || raw === '' ? null : Number(raw));
const round2 = (n: number): number => Math.round(n * 100) / 100;
const same = (a: number, b: number): boolean => Math.abs(a - b) < 0.005;
/** The notice prints lakhs or millions; the column may hold crore. */
const UNIT_SCALES = [0.01, 0.1, 1];

/** Rounding a stored amount may carry: 18.74 crore for 24,99,200 x 75. */
const ROUNDING = 0.0005;
/** The stored amount is the replaced count times the price, and not the corrected one. */
const fromSuperseded = (old: number, corrected: number, superseded: number): boolean =>
  Math.abs(old - superseded) <= superseded * ROUNDING && Math.abs(old - superseded) < Math.abs(old - corrected);

/** Which stored columns hold each share count a notice can correct. */
const COUNT_COLUMNS: ReadonlyArray<[CountField, 'ipo_details' | 'ipo_valuation', string]> = [
  ['totalSharesFloor', 'ipo_valuation', 'totalSharesAtFloor'],
  ['totalSharesCap', 'ipo_valuation', 'totalSharesAtCap'],
  ['freshSharesFloor', 'ipo_valuation', 'freshSharesAtFloor'],
  ['freshSharesFloor', 'ipo_valuation', 'sharesAtFloor'],
  ['freshSharesCap', 'ipo_valuation', 'freshSharesAtCap'],
  ['freshSharesCap', 'ipo_valuation', 'sharesAtCap'],
  ['ofsShares', 'ipo_valuation', 'ofsShares'],
  ['marketMakerShares', 'ipo_details', 'marketMakerShares'],
  ['sharesPostIssue', 'ipo_details', 'sharesPostIssue'],
];

export function planCorrections(
  verdict: NoticeVerdict,
  stored: StoredFigures,
  /** "table|rowId|column" of cells corrected before: a later notice may set the earlier value again. */
  revisable: ReadonlySet<string> = new Set()
): Change[] {
  const changes: Change[] = [];
  const { values, unread } = verdict;

  /** `value` undefined = nothing to say; null = awaited. */
  /** Replaces whatever was planned for the cell before; a value equal to the stored one plans nothing. */
  const put = (
    table: FigureTable,
    row: StoredRow | null,
    column: string,
    value: number | null | undefined,
    calculated?: Calculation
  ): void => {
    if (!row || value === undefined) return;
    const old = num(row[column]);
    if (old === null) return;
    const at = changes.findIndex((c) => c.table === table && c.rowId === row.id && c.column === column);
    if (at >= 0) changes.splice(at, 1);
    if (value !== null && same(value, old) && !revisable.has(`${table}|${row.id}|${column}`)) return;
    changes.push({ table, rowId: row.id, rowKey: row.key, column, old, value, ...(calculated && { calculated }) });
  };

  for (const [field, table, column] of COUNT_COLUMNS) {
    const value = unread.has(field) ? null : values[field];
    const list = table === 'ipo_valuation' ? stored.valuations : [stored.details];
    for (const row of list) put(table, row, column, value);
  }

  for (const row of stored.valuations) bringSharesInLine(row);

  // Old and new both printed: only over the old one.
  const nw = values.netWorth;
  if (nw) {
    const corrected = (row: StoredRow | null): number | undefined => {
      const old = num(row?.netWorth);
      const scale = old === null ? undefined : UNIT_SCALES.find((s) => same(round2(nw.old * s), old));
      return scale === undefined ? undefined : round2(nw.new * scale);
    };
    for (const row of stored.statements) {
      if (num(row.fiscalYear) === nw.fiscalYear) put('financial_statements', row, 'netWorth', corrected(row));
    }
    put('financial_data', stored.financialData, 'netWorth', corrected(stored.financialData));
  }
  const holding = values.promoterHoldingPost;
  const storedHolding = num(stored.financialData?.promoterHoldingPostIssue);
  if (holding && storedHolding !== null && same(storedHolding, holding.old)) {
    put('financial_data', stored.financialData, 'promoterHoldingPostIssue', holding.new);
  }

  return changes;

  /** Rule 5, for one price slot at the floor and at the cap. */
  function bringSharesInLine(row: StoredRow): void {
    const read = (field: CountField): number | undefined => (unread.has(field) ? undefined : values[field]);
    const named = (field: CountField): boolean => unread.has(field) || values[field] !== undefined;
    // Only a filing's offer for sale is a part to calculate from; two that disagree are unclear.
    const issue = stored.filed.has('ipo_details|ofsIssue|') ? num(stored.details?.ofsIssue) : null;
    const shares = stored.filed.has(`ipo_valuation|ofsShares|${row.key}`) ? num(row.ofsShares) : null;
    const unclear = issue !== null && shares !== null && (issue === 0) !== (shares === 0);
    const noSale = !unclear && (issue === 0 || shares === 0);
    const filedSale = unclear ? undefined : noSale ? 0 : (shares ?? undefined);
    const sale = unread.has('ofsShares') ? undefined : (values.ofsShares ?? filedSale);
    const saleFrom = values.ofsShares !== undefined ? 'correction notice' : 'filing';

    for (const at of ['Floor', 'Cap'] as const) {
      const totalField: CountField = `totalShares${at}`;
      const freshField: CountField = `freshShares${at}`;
      if (!named(totalField) && !named(freshField) && !named('ofsShares')) continue;
      const total = read(totalField);
      const fresh = read(freshField);
      const storedTotal = num(row[`totalSharesAt${at}`]);
      const storedFresh = num(row[`freshSharesAt${at}`]) ?? num(row[`sharesAt${at}`]);
      const setTotal = (value: number | null, calculated?: Calculation) =>
        put('ipo_valuation', row, `totalSharesAt${at}`, value, calculated);
      const setFresh = (value: number | null, calculated?: Calculation) => {
        put('ipo_valuation', row, `freshSharesAt${at}`, value, calculated);
        put('ipo_valuation', row, `sharesAt${at}`, value, calculated);
      };

      let newFresh = fresh;
      let newTotal = total;
      if (total !== undefined && fresh !== undefined) {
        // Two printed figures that cannot both be right: neither is shown.
        if (sale !== undefined && total !== fresh + sale) {
          setTotal(null);
          setFresh(null);
          newFresh = newTotal = undefined;
        }
      } else if (total !== undefined) {
        // Which part moved is only certain when the offer for sale is nil or the notice prints it.
        if (sale !== undefined && (noSale || values.ofsShares !== undefined)) {
          newFresh = total - sale;
          setFresh(newFresh, {
            formula: 'fresh = total - offer for sale',
            parts: { totalShares: { value: total, from: 'correction notice' }, ofsShares: { value: sale, from: saleFrom } },
          });
        } else if (sale === undefined || storedFresh === null || storedFresh + sale !== total) {
          setFresh(null);
        }
      } else if (unread.has(totalField) && !unread.has(freshField) && (noSale || sale === undefined)) {
        // The offer changed and nothing says the fresh issue did not.
        newFresh = undefined;
        setFresh(null);
      } else if (unread.has(freshField)) {
        // A part was replaced and cannot be read, so the old total cannot stand either.
        setTotal(null);
      } else if (fresh !== undefined) {
        if (sale !== undefined) {
          newTotal = fresh + sale;
          setTotal(newTotal, {
            formula: 'total = fresh + offer for sale',
            parts: { freshShares: { value: fresh, from: 'correction notice' }, ofsShares: { value: sale, from: saleFrom } },
          });
        } else if (storedTotal !== fresh) {
          setTotal(null);
        }
      }

      if (at !== 'Cap') continue;
      const cap = num(row.priceCap) ?? num(stored.ipo?.priceRangeMax);
      const amount = (table: FigureTable, target: StoredRow | null, column: string, was: number | null, now?: number) => {
        const old = num(target?.[column]);
        // With the new count awaited, an amount that is exactly the old count times the price goes with it.
        const superseded =
          old !== null && cap && was !== null &&
          (now !== undefined ? fromSuperseded(old, now * cap, was * cap) : Math.abs(old - was * cap) <= was * cap * ROUNDING);
        if (superseded) {
          put(table, target, column, null);
        }
      };
      if (newFresh !== undefined || changes.some((c) => c.rowId === row.id && c.column === 'freshSharesAtCap'))
        amount('ipo_details', stored.details, 'freshIssue', storedFresh, newFresh);
      if (newTotal !== undefined || changes.some((c) => c.rowId === row.id && c.column === 'totalSharesAtCap'))
        amount('ipos', stored.ipo, 'issueSize', storedTotal, newTotal);
    }
  }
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
  const receipts = await rows(
    db,
    sql`SELECT table_name, field_name, coalesce(row_key, '') AS row_key FROM field_sources
         WHERE ipo_id = ${id} AND field_name IN ('ofsIssue', 'ofsShares') AND source = 'DRHP'`
  );
  return {
    filed: new Set(receipts.map((r) => `${r.table_name}|${r.field_name}|${r.row_key}`)),
    ipo: (await all(sql`SELECT id, issue_size, price_range_max, '' AS key FROM ipos WHERE id = ${id}`))[0] ?? null,
    details: (await all(sql`SELECT *, '' AS key FROM ipo_details WHERE ipo_id = ${id}`))[0] ?? null,
    // Row keys are the admin's (child-row-keys.ts), so a row hold matches.
    valuations: (await all(sql`SELECT * FROM ipo_valuation WHERE ipo_id = ${id} ORDER BY pricing_event`)).map((r) => ({
      ...r,
      key: ipoValuationRowKey(r.pricingEvent as string) ?? '',
    })),
    financialData: (await all(sql`SELECT *, '' AS key FROM financial_data WHERE ipo_id = ${id}`))[0] ?? null,
    statements: (await all(sql`SELECT * FROM financial_statements WHERE ipo_id = ${id}`)).map((r) => ({
      ...r,
      key: financialStatementsRowKey(Number(r.fiscalYear), r.basis as string) ?? '',
    })),
  };
}

type ReceiptDb = ConstructorParameters<typeof FieldSourcesRepository>[0];
type ApplyDb = NoticeDb & { transaction<T>(run: (tx: NoticeDb & ReceiptDb) => Promise<T>): Promise<T> };
type ReceiptCache = ConstructorParameters<typeof FieldSourcesRepository>[1];

/** The share counts the older filing printed; a notice's table must be near them. */
export function heldCounts(stored: StoredFigures): Partial<Record<CountField, number>> {
  const counts: Partial<Record<CountField, number>> = {};
  for (const [field, table, column] of COUNT_COLUMNS) {
    const list = table === 'ipo_valuation' ? stored.valuations : [stored.details];
    const n = list.map((row) => num(row?.[column])).find((v) => v !== null);
    if (n !== undefined && n !== null) counts[field] ??= n;
  }
  return counts;
}

/** Returns the changes written. Safe to run after every filing pass: a corrected row plans no change. */
export async function applyCorrections(db: ApplyDb, ipoId: string, cache: ReceiptCache): Promise<Change[]> {
  const notices = await loadCountingNotices(db, ipoId);
  const read = notices.filter((n) => n.pages.length > 0);
  if (read.length === 0) return [];

  const [price] = await rows(db, sql`SELECT price_range_min, price_range_max, company_name FROM ipos WHERE id = ${ipoId}::uuid`);
  const band = { floor: num(price?.price_range_min), cap: num(price?.price_range_max) };
  const notice = read[read.length - 1];
  const documentId = notice.id;
  const exchange = /bseindia/i.test(notice.url ?? '') ? 'BSE' : 'NSE';

  // What this step replaced before, under any notice: the figures the older filing printed.
  const replaced = new Map<string, string[]>();
  // And what it wrote itself, which a later notice may correct again.
  const written = new Map<string, string[]>();
  for (const r of await rows(
    db,
    sql`SELECT table_name, evidence->>'rowId' AS row_id, field_name, value1, value2 FROM data_conflicts
         WHERE ipo_id = ${ipoId}::uuid AND evidence->>'origin' = 'CORRIGENDUM' AND evidence ? 'rowId'
         ORDER BY detected_at`
  )) {
    const at = `${r.table_name}|${r.row_id}|${r.field_name}`;
    replaced.set(at, [...(replaced.get(at) ?? []), String(r.value1)]);
    written.set(at, [...(written.get(at) ?? []), String(r.value2)]);
  }

  const actual = await loadStored(db, ipoId);
  // Plan against the older filing's figures (a blank stands for the one replaced), so that money and
  // other worked-out figures can still be derived, and 'apply' can fill what 'hold' blanked.
  const basis = structuredClone(actual);
  const current = new Map<string, unknown>();
  const byTable: Array<[FigureTable, StoredRow[]]> = [
    ['ipos', basis.ipo ? [basis.ipo] : []],
    ['ipo_details', basis.details ? [basis.details] : []],
    ['ipo_valuation', basis.valuations],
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
        // A share count is planned from the older filing's figure even once corrected, so that an
        // amount still worked from it is recognised.
        // The first value replaced is what the filing printed.
        if (row[column] === null || table === 'ipo_valuation') row[column] = before[0];
      }
    }
  }

  // A table must agree with what the older filing printed, never with what the page shows now.
  // Every corrected cell goes back to the first value replaced: what the filing printed.
  const older = structuredClone(actual);
  for (const [table, list] of [['ipo_details', older.details ? [older.details] : []], ['ipo_valuation', older.valuations]] as const) {
    for (const row of list) {
      for (const column of Object.keys(row)) {
        const before = replaced.get(`${table}|${row.id}|${column}`);
        if (before) row[column] = before[0];
      }
    }
  }
  const company = { name: String(price?.company_name ?? ''), counts: heldCounts(older) };
  const verdict = combineVerdicts(
    read.map((n) => readNotice(n.pages, band, company)),
    read.map(noticeDate),
    read.map((n) => n.seen_date?.slice(0, 10) ?? null)
  );

  const planned = planCorrections(verdict, basis, new Set(replaced.keys())).flatMap((c): Change[] => {
    const at = `${c.table}|${c.rowId}|${c.column}`;
    const before = replaced.get(at);
    if (!before) return [c];
    const now = num(current.get(at));
    // Blank: fill it if there is now a value. A figure that is not one we replaced is someone's newer one.
    if (now === null) return c.value === null ? [] : [{ ...c, old: null }];
    const ours = before.includes(String(now)) || written.get(at)!.includes(String(now));
    return ours && c.value !== now ? [{ ...c, old: now }] : [];
  });

  if (verdict.unclearTable) {
    logger.info({ ipoId, documentId }, '[OD-339] a notice table is in an unknown layout or may belong to another company; check it');
  }
  if (planned.length === 0) {
    logger.info(
      { ipoId, documentId, topics: [...verdict.topics], values: verdict.values, unread: [...verdict.unread], unclearTable: verdict.unclearTable },
      '[OD-339] correction notice on file; no stored figure to change'
    );
  }
  const changes: Change[] = [];
  for (const change of planned) {
    const singleton = change.table === 'ipos' || change.table === 'ipo_details' || change.table === 'financial_data';
    const rowKey = singleton ? '' : change.rowKey;
    // One transaction per figure: the value, its log and its field_sources receipt stand or fall together,
    // and the admin's lock is held from the check to the write. This SQL write is the recorded exception
    // to writing through upsertIPO (OD-339).
    let written: boolean;
    try {
      const applied = change.value !== null;
      written = await db.transaction(async (tx) => {
        // An admin's lock, hide, field hold or list ownership always wins.
        const holdTable = protectionTableName(change.table, rowKey);
        const hold = (await lockAndReadFieldHolds(tx as never, [ipoId], holdTable)).get(ipoId);
        if (!hold || hold.writeBlocked || hold.hidden || hold.protectedFields.has(change.column)) return false;
        if (change.table === 'financial_statements') {
          if ((await lockAndReadListOwnership(tx as never, ipoId, 'financial_statements')).owned) return false;
        }

        // Only over the value the plan was made against: a newer one is left alone.
        const updated = await rows(
          tx,
          sql`UPDATE ${sql.identifier(change.table)}
                 SET ${sql.identifier(snake(change.column))} = ${change.value}${
                   change.table === 'financial_data' ? sql`` : sql`, updated_at = (now() AT TIME ZONE 'UTC')`
                 }
               WHERE id = ${change.rowId}::uuid AND ${sql.identifier(snake(change.column))} IS NOT DISTINCT FROM ${change.old}
               RETURNING id`
        );
        if (updated.length === 0) return false;

        if (change.old !== null) {
          const key = createHash('sha256')
            .update(`${documentId}|${change.table}|${change.rowId}|${change.column}|${change.old}`)
            .digest('hex');
          await tx.execute(sql`
            INSERT INTO data_conflicts
              (ipo_id, table_name, row_key, field_name, source1, value1, source2, value2,
               severity, document_id, suggestion_key, evidence, resolved_at, resolved_by, resolution_reason)
            VALUES (${ipoId}::uuid, ${change.table}, ${change.rowKey}, ${change.column}, 'DRHP', ${String(change.old)},
               ${exchange}, ${change.value === null ? 'not readable in the notice' : String(change.value)},
               'WARNING', ${documentId}::uuid, ${key},
               ${JSON.stringify({ origin: 'CORRIGENDUM', rowId: change.rowId, calculated: change.calculated })}::jsonb,
               ${applied ? sql`(now() AT TIME ZONE 'UTC')` : null}, ${applied ? 'SYSTEM' : null},
               ${applied ? 'CORRIGENDUM' : CORRECTION_HELD})
            ON CONFLICT (suggestion_key) DO NOTHING`);
        }
        // The queue row opened while the figure was awaited is answered once a value is written.
        if (applied) {
          await tx.execute(sql`
            UPDATE data_conflicts
               SET resolved_at = (now() AT TIME ZONE 'UTC'), resolved_by = 'SYSTEM', resolution_reason = 'CORRIGENDUM'
             WHERE ipo_id = ${ipoId}::uuid AND table_name = ${change.table} AND field_name = ${change.column}
               AND evidence->>'rowId' = ${change.rowId} AND resolution_reason = ${CORRECTION_HELD} AND resolved_at IS NULL`);
        }
        await new FieldSourcesRepository(tx, cache).trackFieldUpdate({
          ipoId,
          tableName: change.table,
          rowKey,
          fieldName: change.column,
          source: 'DRHP',
          ...(change.old !== null && { previousValue: String(change.old) }),
          dataLineage: { docType: 'CORRIGENDUM', documentId, ...(change.calculated && { calculated: change.calculated }) },
        });
        return true;
      });
    } catch (error) {
      // Nothing of this figure was saved; the next pass plans it again. The others still go on.
      logger.error(
        { ipoId, documentId, ...change, error: (error as Error).message, cause: (error as { cause?: { message?: string } }).cause?.message },
        '[OD-339] figure not corrected'
      );
      continue;
    }
    if (!written) {
      logger.info({ ipoId, documentId, ...change }, '[OD-339] figure held by an admin or changed since it was read; left as it is');
      continue;
    }
    // Again after the commit: a reader may have refilled a key while the transaction was open.
    try {
      await cache.del(...fieldSourceCacheKeys(ipoId, change.table, change.column, rowKey));
    } catch (error) {
      logger.warn({ ipoId, error: (error as Error).message }, '[OD-339] cache not cleared; it expires on its own');
    }
    logger.warn({ ipoId, documentId, ...change }, '[OD-339] stored figure replaced after a correction notice');
    changes.push(change);
  }
  return changes;
}
