import { sql, type SQL } from 'drizzle-orm';
import type { FieldCell } from './field-cell';
import { LEGACY_FIELDS, LEGACY_TOOL, type LegacyField, type LegacyPlan } from './legacy-rows';

// D49 (resolves D20 vs D23): the one-time W9 cleanup may pass the 7-day lock ONLY to fill a BLANK column on an old
// listed IPO. It never changes a non-blank value (the UPDATE itself says `column IS NULL`), a differing value stays
// on the review list, and an admin-locked or hidden row is still skipped. Nothing else in the write path calls this.
export const LEGACY_CLEANUP_ACTION = 'LEGACY_CLEANUP';

/** The only columns this cleanup can write, keyed by legacy field. A fixed list: no caller-supplied identifier reaches SQL. */
export const LEGACY_FILL_COLUMNS: Record<LegacyField, { column: string; fieldSourceName: string }> = {
  lot_size: { column: 'lot_size', fieldSourceName: 'lotSize' },
  face_value: { column: 'face_value', fieldSourceName: 'faceValue' },
  isin: { column: 'isin', fieldSourceName: 'isin' },
  allotment_date: { column: 'allotment_date', fieldSourceName: 'allotmentDate' },
};

export interface LegacyFill {
  field: LegacyField;
  column: string;
  value: string | number;
  quote: string | null;
}

function cleanValue(field: LegacyField, raw: unknown): string | number | null {
  const s = String(raw ?? '').trim();
  if (field === 'lot_size' || field === 'face_value') {
    const n = Number(s.replace(/,/g, ''));
    return Number.isInteger(n) && n > 0 ? n : null; // both columns are integers: a fraction goes to review, not a rounded write
  }
  if (field === 'isin') return /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(s.toUpperCase()) ? s.toUpperCase() : null;
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/** Pure: the fills D49 allows. Only a FILLED outcome (stored blank, Chittorgarh stated a value) produces one. */
export function planLegacyFills(plan: Pick<LegacyPlan, 'outcomes'>, cells: Partial<Record<LegacyField, FieldCell>> | null): LegacyFill[] {
  const fills: LegacyFill[] = [];
  for (const field of LEGACY_FIELDS) {
    if (plan.outcomes[field] !== 'FILLED') continue;
    const cell = cells?.[field];
    const value = cell?.status === 'STATED' ? cleanValue(field, cell.value) : null;
    if (value === null) continue;
    fills.push({ field, column: LEGACY_FILL_COLUMNS[field].column, value, quote: cell?.quote ?? null });
  }
  return fills;
}

/**
 * The statement parts of one fill, for the shared repair helper `updateRowsReturningChanges` (scraper/scripts/lib/repair-tool.ts),
 * which owns the UPDATE itself (write ratchet: no new file may write `ipos`). The guard is the guarantee: the column must be
 * NULL (or an empty ISIN), the row must be listed, not hidden and not field-protected. The admin row lock is read by the caller through the shared
 * scraperWriteBlockedRaw predicate (the lock may be read nowhere else, scraper-write-block-sites.test.ts).
 */
export function legacyFillStatement(fill: LegacyFill): { guard: SQL; set: SQL; columns: string[] } {
  const col = LEGACY_FILL_COLUMNS[fill.field]?.column;
  if (!col || col !== fill.column) throw new Error(`legacy cleanup: column ${fill.column} is not on the allowed list`);
  const c = sql.raw(col);
  const protectedField = LEGACY_FILL_COLUMNS[fill.field].fieldSourceName;
  const blankTest = fill.field === 'isin' ? sql`(${c} IS NULL OR btrim(${c}) = '')` : sql`${c} IS NULL`;
  const guard = sql`status = 'LISTED' AND ${blankTest}
       AND hidden_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM field_protection_metadata p
                        WHERE p.ipo_id = ipos.id AND p.table_name = 'ipos' AND p.field_name = ${protectedField} AND p.is_protected)`;
  return { guard, set: sql`${c} = ${fill.value}, updated_at = now()`, columns: [col] };
}

/** The value the guarded UPDATE replaced, read from its own RETURNING. A missing entry or a non-blank value is a refusal (D49). */
export function assertFillReplacedBlank(changes: ReadonlyArray<{ field: string; before: unknown }>, column: string): unknown {
  const entry = changes.find((c) => c.field === column);
  if (!entry) throw new Error(`legacy cleanup: the update returned no old value for ${column}`);
  if (entry.before !== null && entry.before !== undefined && String(entry.before).trim() !== '') {
    throw new Error(`legacy cleanup would have overwritten ${column}`);
  }
  return entry.before;
}

export function legacyCleanupAuditRow(ipoId: string, fill: LegacyFill, pageLink: string | null, oldValue: unknown = null) {
  return {
    adminUser: LEGACY_TOOL,
    actionType: LEGACY_CLEANUP_ACTION,
    ipoId,
    tableName: 'ipos',
    fieldName: fill.column,
    oldValue: oldValue === null || oldValue === undefined ? null : String(oldValue),
    newValue: String(fill.value),
    details: { decision: 'D49', source: 'CHITTORGARH', page: pageLink, quote: fill.quote },
    success: true,
  };
}
