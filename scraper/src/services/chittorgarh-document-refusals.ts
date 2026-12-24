/**
 * A number the document reader refused does not come back through a Chittorgarh fill (R-PR2166 W1).
 * The refusals are the open `field_extraction_failures` rows a document check filed.
 */
import { sql } from 'drizzle-orm';
import { REFUSAL_RULE } from './final-document-refusals.js';

export interface RefusedNumber {
  table: string;
  field: string;
  /** As the document printed it: for an amount, in the document's unit. */
  value: string;
}

/** A document's crore, lakh and million, either way round. Only amounts change unit. */
export const AMOUNT_UNIT_FACTORS = [1, 10, 100, 0.1, 0.01] as const;

export function wasRefused(
  refusals: readonly RefusedNumber[] | undefined,
  tables: readonly string[],
  fields: readonly string[],
  next: unknown,
  factors: readonly number[] = [1]
): boolean {
  if (next === null || next === undefined || next === '') return false;
  return (refusals ?? []).some((r) => {
    if (!tables.includes(r.table) || !fields.includes(r.field)) return false;
    if (r.value === String(next)) return true;
    const a = Number(r.value);
    const b = Number(next);
    return r.value.trim() !== '' && Number.isFinite(a) && Number.isFinite(b) && factors.some((f) => Math.abs(a * f - b) < 0.005);
  });
}

export async function loadRefusedNumbers(
  db: { execute(query: ReturnType<typeof sql>): Promise<unknown> },
  ipoId: string
): Promise<RefusedNumber[]> {
  const rows = ((await db.execute(sql`
    select table_name as "table", field_name as field, extracted_value as value, rule_id as rule
      from field_extraction_failures
     where ipo_id = ${ipoId}::uuid and resolved_at is null and extracted_value is not null`)) as { rows: Array<RefusedNumber & { rule: string }> }).rows;
  return rows.filter((r) => REFUSAL_RULE.test(r.rule)).map(({ table, field, value }) => ({ table, field, value }));
}
