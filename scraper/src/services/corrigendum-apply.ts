/**
 * Puts what a correction notice says into the stored rows (OD-339). The hold on NEW writes from the
 * older filing lives in unchecked-corrigendum.ts; this handles values ALREADY stored.
 *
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
import { combineVerdicts, readNotice, type NoticeVerdict } from './corrigendum-verdict.js';
import { loadCountingNotices, type NoticeDb } from './unchecked-corrigendum.js';

/**
 * The one switch (OD-339). 'apply': write the corrected value. 'hold': blank the old value and queue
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
  /** A string is the reservation limits as JSON. */
  old: number | string | null;
  /** null = blank the old figure. */
  value: number | string | null;
  /** What the notice (or the sum of two proven figures) says, even when the value written is blank. */
  proposed: number | string | null;
  /** True when worked out from the correction rather than printed by it. */
  derived: boolean;
}

const num = (raw: unknown): number | null => (raw === null || raw === undefined || raw === '' ? null : Number(raw));
const round2 = (n: number): number => Math.round(n * 100) / 100;
/** The stored or printed limits in one spelling, so they compare as text. */
export function splitText(raw: unknown): string | null {
  const v = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Partial<Record<'qib' | 'nii' | 'retail', unknown>> | null | undefined;
  return v ? JSON.stringify({ qib: num(v.qib), nii: num(v.nii), retail: num(v.retail) }) : null;
}
const close = (a: number, b: number): boolean => Math.abs(a - b) < 0.006;
/** Rounding a stored amount may carry: 18.74 crore for 24,99,200 x 75. */
const ROUNDING = 0.0005;
/**
 * A worked-out amount contradicts the correction only when it is the superseded calculation and not the
 * corrected one. 18.80 crore for 25,07,200 x 75 is closer to the corrected figure, so it stands.
 */
const fromSuperseded = (old: number, corrected: number, superseded: number): boolean =>
  Math.abs(old - superseded) <= superseded * ROUNDING && Math.abs(old - superseded) < Math.abs(old - corrected);
/** Rupees or crore: what a market capitalisation column may hold. */
const AMOUNT_UNITS = [1, 1e7];
/** The notice prints lakhs or millions; the column may hold crore. */
const UNIT_SCALES = [0.01, 0.1, 1];

/**
 * A stored figure changes only when it conflicts with the correction: a figure the notice names, or one
 * worked out from a named figure. Anything else is left alone, and so is anything that cannot be shown
 * to conflict.
 */
export function planCorrections(
  verdict: NoticeVerdict,
  stored: StoredFigures,
  mode: CorrectionMode
): Change[] {
  const changes: Change[] = [];
  const { topics, values } = verdict;

  const push = (table: FigureTable, row: StoredRow, column: string, proposed: number | null, derived: boolean): void => {
    changes.push({
      table,
      rowId: row.id,
      rowKey: row.key,
      column,
      old: num(row[column]),
      value: mode === 'apply' ? proposed : null,
      proposed,
      derived,
    });
  };
  /** A proven figure replaces a different stored one. No proven figure, no change. */
  const put = (
    table: FigureTable,
    row: StoredRow | null,
    column: string,
    proven: number | undefined,
    derived = false
  ): void => {
    if (!row || proven === undefined) return;
    const old = num(row[column]);
    if (old === null || close(proven, old)) return;
    push(table, row, column, proven, derived);
  };

  const total = values.totalShares;
  const totalCap = values.totalSharesCap ?? total;
  const totalFloor = values.totalSharesFloor ?? total;
  const storedTotal = (v: StoredRow | undefined): number | null =>
    num(v?.totalSharesAtCap) ?? num(v?.totalSharesAtFloor);
  const sellers =
    (num(stored.details?.ofsIssue) ?? 0) > 0 || stored.valuations.some((v) => (num(v.ofsShares) ?? 0) > 0);
  /**
   * The corrected fresh count. When the notice prints only the total, it is the total's: a stored fresh
   * count equal to the stored total was the whole offer. Any other fresh count is not the notice's.
   */
  const freshAt = (v: StoredRow | undefined, at: 'AtFloor' | 'AtCap'): number | undefined => {
    const named = at === 'AtFloor' ? values.freshSharesFloor : values.freshSharesCap;
    if (named !== undefined) return named;
    const fresh = num(v?.[`freshShares${at}`]) ?? num(v?.[`shares${at}`]);
    return !sellers && fresh !== null && fresh === storedTotal(v) ? total : undefined;
  };

  const pre = num(stored.details?.sharesPreIssue);
  const first = stored.valuations[0];
  const oldFresh = num(first?.freshSharesAtCap) ?? num(first?.sharesAtCap);
  const freshCap = freshAt(first, 'AtCap');
  const freshFloor = freshAt(first, 'AtFloor') ?? values.freshSharesFloor;
  const post = pre !== null && freshCap !== undefined ? pre + freshCap : undefined;

  for (const v of stored.valuations) {
    put('ipo_valuation', v, 'totalSharesAtFloor', totalFloor);
    put('ipo_valuation', v, 'totalSharesAtCap', totalCap);
    for (const at of ['AtFloor', 'AtCap'] as const) {
      const fresh = freshAt(v, at);
      put('ipo_valuation', v, `freshShares${at}`, fresh, total !== undefined);
      put('ipo_valuation', v, `shares${at}`, fresh, total !== undefined);
      const mcap = num(v[`mcap${at}`]);
      const was = num(v[`freshShares${at}`]) ?? num(v[`shares${at}`]);
      const price = num(v[`price${at.slice('At'.length)}`]);
      if (mcap === null || pre === null || price === null || was === null || fresh === undefined) continue;
      const unit = AMOUNT_UNITS.find((u) =>
        fromSuperseded(mcap, ((pre + fresh) * price) / u, ((pre + was) * price) / u)
      );
      if (unit !== undefined) put('ipo_valuation', v, `mcap${at}`, round2((mcap * (pre + fresh)) / (pre + was)), true);
    }
    put('ipo_valuation', v, 'ofsShares', values.ofsShares);
  }

  // The count after the offer: replaced when the notice prints it, or when it was worked out from the
  // superseded fresh count. A printed floor count is left as it is.
  const oldPost = num(stored.details?.sharesPostIssue);
  const floorPost = pre !== null && freshFloor !== undefined ? pre + freshFloor : null;
  if (
    oldPost !== null &&
    oldPost !== floorPost &&
    (verdict.namesPostShares || (pre !== null && oldFresh !== null && oldPost === pre + oldFresh))
  ) {
    put('ipo_details', stored.details, 'sharesPostIssue', post, true);
  }

  // A market maker count the notice does not give conflicts only when it no longer adds up (Harit).
  const marketMaker = num(stored.details?.marketMakerShares);
  if (values.marketMakerShares !== undefined) {
    put('ipo_details', stored.details, 'marketMakerShares', values.marketMakerShares);
  } else if (verdict.readable && topics.has('market_maker') && stored.details && marketMaker !== null) {
    const offerShares = total ?? storedTotal(first);
    const categories = ['qibSharesOffered', 'niiSharesOffered', 'retailSharesOffered'].map((c) => num(stored.details?.[c]));
    const employee = num(stored.details.employeeSharesOffered) ?? 0;
    const anchor = num(stored.details.anchorSharesOffered) ?? 0;
    if (offerShares !== null && offerShares !== undefined && categories.every((c) => c !== null)) {
      const rest = offerShares - (categories as number[]).reduce((sum, c) => sum + c, employee);
      // The anchor portion is inside the QIB count for some filers and beside it for others.
      if (marketMaker !== rest && marketMaker !== rest - anchor) {
        push('ipo_details', stored.details, 'marketMakerShares', null, false);
      }
    }
  }

  // Money follows a share count only when it was that count times the cap price.
  const cap = num(first?.priceCap) ?? num(stored.ipo?.priceRangeMax);
  const money = (table: FigureTable, row: StoredRow | null, column: string, was: number | null, now: number | undefined) => {
    const old = num(row?.[column]);
    if (old === null || !cap || was === null || now === undefined) return;
    if (fromSuperseded(old, now * cap, was * cap)) put(table, row, column, round2((old * now) / was), true);
  };
  money('ipo_details', stored.details, 'freshIssue', oldFresh, freshCap);
  money('ipos', stored.ipo, 'issueSize', storedTotal(first) ?? (total !== undefined ? oldFresh : null), totalCap);

  // The reservation limits. With none stored, 'hold' still records that the notice is why it is blank.
  if (stored.details && topics.has('reservation_split')) {
    const old = splitText(stored.details.allocationPct);
    const next = splitText(values.allocationPct);
    // supersededPct is set only when the notice has a passage on the reservation (an unread one has none).
    // With no new set printed, that passage leaves the stored limits unproven.
    const conflicts = next ? old !== next : values.supersededPct !== undefined;
    if (old === null ? values.allocationPct !== undefined || values.supersededPct !== undefined : conflicts) {
      const value = mode === 'apply' ? next : null;
      changes.push({
        table: 'ipo_details',
        rowId: stored.details.id,
        rowKey: stored.details.key,
        column: 'allocationPct',
        old,
        value,
        proposed: next,
        derived: false,
      });
    }
  }

  // A reservation row is changed only on a proven figure: they also come from the exchange, which
  // publishes the corrected ones.
  for (const row of stored.reservation) {
    if (String(row.key).toUpperCase() === 'QIB') put('ipo_reservation', row, 'shares', values.qibShares);
  }

  const nw = values.netWorth;
  if (nw) {
    const corrected = (row: StoredRow | null): number | undefined => {
      const old = num(row?.netWorth);
      const scale = old === null ? undefined : UNIT_SCALES.find((s) => close(round2(nw.old * s), old));
      return scale === undefined ? undefined : round2(nw.new * scale);
    };
    for (const row of stored.statements) {
      if (num(row.fiscalYear) === nw.fiscalYear) put('financial_statements', row, 'netWorth', corrected(row));
    }
    put('financial_data', stored.financialData, 'netWorth', corrected(stored.financialData));
  }

  const holding = values.promoterHoldingPost;
  const storedHolding = num(stored.financialData?.promoterHoldingPostIssue);
  // Within 0.02 of the old print, the stored figure is the same measure (73.72 for a printed 73.71).
  if (holding && storedHolding !== null && Math.abs(storedHolding - holding.old) <= 0.021) {
    put('financial_data', stored.financialData, 'promoterHoldingPostIssue', holding.new);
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
    valuations: (await all(sql`SELECT * FROM ipo_valuation WHERE ipo_id = ${id} ORDER BY pricing_event`)).map((r) => ({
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

type ReceiptDb = ConstructorParameters<typeof FieldSourcesRepository>[0];
type ApplyDb = NoticeDb & { transaction<T>(run: (tx: NoticeDb & ReceiptDb) => Promise<T>): Promise<T> };
type ReceiptCache = ConstructorParameters<typeof FieldSourcesRepository>[1];

/** Returns the changes written. Safe to run after every filing pass: a corrected row plans no change. */
export async function applyCorrections(
  db: ApplyDb,
  ipoId: string,
  cache: ReceiptCache,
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
        // A share count is planned from the older filing's figure even once corrected, so that money
        // written back from that filing is still recognised as superseded.
        if (row[column] === null || table === 'ipo_valuation') row[column] = before[before.length - 1];
      }
    }
  }

  const planned = planCorrections(verdict, basis, mode).flatMap((c): Change[] => {
    const at = `${c.table}|${c.rowId}|${c.column}`;
    const before = replaced.get(at);
    if (!before) return [c];
    const now = c.column === 'allocationPct' ? splitText(current.get(at)) : num(current.get(at));
    // Blank: fill it if there is a value to write. A figure that is not one we replaced is someone's newer one.
    if (now === null) return c.value === null ? [] : [{ ...c, old: null }];
    return before.includes(String(now)) ? [{ ...c, old: now }] : [];
  });

  const changes: Change[] = [];
  const applied = mode === 'apply';
  const unexplained = verdict.topics.has('reservation_split') && !verdict.values.allocationPct;
  if (unexplained) {
    const reason = verdict.values.supersededPct ? 'reservation passage not explained' : 'notice could not be read';
    await db.execute(sql`
      INSERT INTO data_conflicts
        (ipo_id, table_name, row_key, field_name, source1, value1, source2, value2, severity, document_id, suggestion_key, evidence)
      VALUES (${ipoId}::uuid, 'ipo_details', '', 'allocationPct', 'DRHP', ${splitText(actual.details?.allocationPct) ?? 'blank'},
         ${exchange}, ${`check the notice: ${reason}`}, 'WARNING', ${documentId}::uuid,
         ${createHash('sha256').update(`${documentId}|split-check`).digest('hex')},
         ${JSON.stringify({ origin: 'CORRIGENDUM', check: reason })}::jsonb)
      ON CONFLICT (suggestion_key) DO NOTHING`);
  }
  for (const change of planned) {
    // A blank over a blank only records why it is blank, once.
    if (change.old === null && change.value === null) {
      const noted = await rows(
        db,
        sql`SELECT 1 FROM field_sources WHERE ipo_id = ${ipoId}::uuid AND table_name = ${change.table}
              AND field_name = ${change.column} AND data_lineage->>'docType' = 'CORRIGENDUM'`
      );
      if (noted.length > 0) continue;
    }
    const singleton = change.table === 'ipos' || change.table === 'ipo_details' || change.table === 'financial_data';
    const rowKey = singleton ? '' : change.rowKey;
    // One transaction per figure: the value, its log and its field_sources receipt stand or fall together,
    // and the admin's lock is held from the check to the write. This SQL write is the recorded exception
    // to writing through upsertIPO (OD-339).
    let written: boolean;
    try {
      written = await db.transaction(async (tx) => {
        // An admin's lock, hide, field hold or list ownership always wins.
        const holdTable = protectionTableName(change.table, rowKey);
        const hold = (await lockAndReadFieldHolds(tx as never, [ipoId], holdTable)).get(ipoId);
        if (!hold || hold.writeBlocked || hold.hidden || hold.protectedFields.has(change.column)) return false;
        if (change.table === 'financial_statements') {
          if ((await lockAndReadListOwnership(tx as never, ipoId, 'financial_statements')).owned) return false;
        }

        // The limits are one jsonb column; every other figure is a number.
        const bind = (v: number | string | null) => (change.column === 'allocationPct' ? sql`${v}::jsonb` : sql`${v}`);
        // Only over the value the plan was made against: a newer one is left alone.
        const updated = await rows(
          tx,
          sql`UPDATE ${sql.identifier(change.table)}
                 SET ${sql.identifier(snake(change.column))} = ${bind(change.value)}${
                   change.table === 'financial_data' ? sql`` : sql`, updated_at = (now() AT TIME ZONE 'UTC')`
                 }
               WHERE id = ${change.rowId}::uuid AND ${sql.identifier(snake(change.column))} IS NOT DISTINCT FROM ${bind(change.old)}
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
               ${exchange}, ${change.proposed === null ? 'not readable in the notice' : String(change.proposed)},
               'WARNING', ${documentId}::uuid, ${key},
               ${JSON.stringify({ origin: 'CORRIGENDUM', derived: change.derived, mode, rowId: change.rowId })}::jsonb,
               ${applied ? sql`(now() AT TIME ZONE 'UTC')` : null}, ${applied ? 'SYSTEM' : null},
               ${applied ? 'CORRIGENDUM' : CORRECTION_HELD})
            ON CONFLICT (suggestion_key) DO NOTHING`);
        }
        // The queue rows 'hold' opened for this figure are answered once a value is written.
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
          dataLineage: { docType: 'CORRIGENDUM', documentId, correction: mode },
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
