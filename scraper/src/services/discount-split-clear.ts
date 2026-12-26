/**
 * Row E-discount-known-late. A fresh or offer for sale amount worked out as shares x price is wrong once
 * the offer turns out to have an employee discount, and unproven while an employee portion's discount is
 * not announced. A later read blanks such a stored amount unless it wrote the figure itself.
 */
import { sql } from 'drizzle-orm';
import { lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import type { RereadExecutor } from './reread-answer-clear.js';
import logger from '../utils/logger.js';

export type SplitLeg = 'freshIssue' | 'ofsIssue';
const LEGS = [
  { column: 'freshIssue', sqlColumn: 'fresh_issue' },
  { column: 'ofsIssue', sqlColumn: 'ofs_issue' },
] as const;

/**
 * Whether the discount makes shares x price untrustworthy: a discount is known, or the offer has an
 * employee portion and nothing has said yet what its discount is (a red herring prints it as [●]).
 */
export function sharesTimesPriceUnproven(discount: number | null, employeePortion: boolean): boolean {
  return discount === null ? employeePortion : discount > 0;
}

/** The stored legs that are exactly shares x price; a zero partner of one goes with it (F-51). */
export function workedOutLegs(
  stored: Readonly<Record<SplitLeg, number | null>>,
  counts: Readonly<Record<SplitLeg, ReadonlyArray<number>>>,
  price: number
): SplitLeg[] {
  const computed = LEGS.map((l) => l.column).filter(
    (leg) => stored[leg] !== null && counts[leg].some((n) => n > 0 && Math.abs((stored[leg] as number) - n * price) < 1)
  );
  if (computed.length === 0) return [];
  return LEGS.map((l) => l.column).filter((leg) => computed.includes(leg) || stored[leg] === 0);
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));

export async function clearDiscountedSplit(
  db: RereadExecutor,
  input: {
    ipoId: string;
    documentDiscount: number | null;
    documentEmployeePortion: boolean;
    documentCounts: Readonly<Record<SplitLeg, number | null>>;
    written: ReadonlySet<string>;
  }
): Promise<SplitLeg[]> {
  const cleared: SplitLeg[] = [];
  await db.transaction(async (tx) => {
    const hold = (await lockAndReadFieldHolds(tx, [input.ipoId], protectionTableName('ipo_details', ''))).get(input.ipoId);
    if (!hold || hold.hidden) return;
    const [row] = (
      await tx.execute(sql`
        SELECT d.fresh_issue, d.ofs_issue, d.employee_discount, d.employee_shares_offered, i.price_range_max
          FROM ipo_details d JOIN ipos i ON i.id = d.ipo_id WHERE d.ipo_id = ${input.ipoId}::uuid LIMIT 1`)
    ).rows as Array<Record<string, unknown>>;
    const price = num(row?.price_range_max);
    if (!row || !price || price <= 0) return;
    const discount = input.documentDiscount ?? num(row.employee_discount);
    const portion = input.documentEmployeePortion || Number(row.employee_shares_offered ?? 0) > 0;
    if (!sharesTimesPriceUnproven(discount, portion)) return;
    const valuations = (
      await tx.execute(sql`
        SELECT fresh_shares_at_cap, ofs_shares FROM ipo_valuation WHERE ipo_id = ${input.ipoId}::uuid`)
    ).rows as Array<Record<string, unknown>>;
    const counts = (leg: SplitLeg, column: string): number[] =>
      [input.documentCounts[leg], ...valuations.map((v) => num(v[column]))].filter((n): n is number => n !== null);
    const legs = workedOutLegs(
      { freshIssue: num(row.fresh_issue), ofsIssue: num(row.ofs_issue) },
      { freshIssue: counts('freshIssue', 'fresh_shares_at_cap'), ofsIssue: counts('ofsIssue', 'ofs_shares') },
      price
    );
    for (const { column, sqlColumn } of LEGS) {
      if (!legs.includes(column) || input.written.has(column) || hold.protectedFields.has(column)) continue;
      const [source] = (
        await tx.execute(sql`
          SELECT source FROM field_sources
           WHERE ipo_id = ${input.ipoId}::uuid AND table_name = 'ipo_details' AND row_key = '' AND field_name = ${column}
           LIMIT 1`)
      ).rows as Array<{ source: string | null }>;
      if (source?.source === 'ADMIN') continue;
      await tx.execute(sql`
        UPDATE ipo_details SET ${sql.identifier(sqlColumn)} = NULL, updated_at = now() WHERE ipo_id = ${input.ipoId}::uuid`);
      await tx.execute(sql`
        WITH gone AS (
          DELETE FROM field_sources
           WHERE ipo_id = ${input.ipoId}::uuid AND table_name = 'ipo_details' AND row_key = '' AND field_name = ${column}
          RETURNING *)
        INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
        SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g),
               'worked out as shares x price, which an employee discount does not allow' FROM gone g`);
      cleared.push(column);
    }
  });
  if (cleared.length > 0) logger.info({ ipoId: input.ipoId, cleared }, '[discount-split-clear] shares x price amounts blanked');
  return cleared;
}
