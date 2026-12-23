import { getTableColumns, type Table } from 'drizzle-orm';

/**
 * Leaves out every figure too large for its numeric(precision, scale) column. One such figure
 * makes Postgres refuse the whole row (22003), losing every other value with it: Oswal Cables'
 * draft share count, read as EPS, lost the IPO's financial_data save. A figure that large is a
 * misread, so it is not rounded or clipped; its column is left as stored.
 */
export function fitNumericColumns<T extends Record<string, unknown>>(
  table: Table,
  values: T
): { fitted: T; dropped: Array<{ column: string; value: string }> } {
  const columns = getTableColumns(table) as Record<string, { precision?: number; scale?: number }>;
  const fitted: Record<string, unknown> = {};
  const dropped: Array<{ column: string; value: string }> = [];
  for (const [key, value] of Object.entries(values)) {
    const { precision, scale } = columns[key] ?? {};
    if (precision !== undefined && value !== null && value !== undefined) {
      const rounded = Number(Number(value).toFixed(scale ?? 0));
      if (!Number.isFinite(rounded) || Math.abs(rounded) >= 10 ** (precision - (scale ?? 0))) {
        dropped.push({ column: key, value: String(value) });
        continue;
      }
    }
    fitted[key] = value;
  }
  return { fitted: fitted as T, dropped };
}
