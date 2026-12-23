/** The `ipos` write gate's equality test, shared by the no-op diff and the kept-value filter. */

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '' || !/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toTimestamp(value: unknown): number | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === 'string') {
    // Only treat date-SHAPED strings as dates; a plain "12" must stay a number.
    if (!/^\d{4}-\d{2}-\d{2}/.test(value.trim())) return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.getTime();
  }
  return null;
}

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

/**
 * Round-4 L3: pg `date` columns (openDate/closeDate/allotmentDate/listingDate)
 * come back as bare 'YYYY-MM-DD' strings, while the incoming scraped value can
 * be a full `Date` at some other clock time on the SAME calendar day. Compared
 * as epoch timestamps those never match, so the field looks "changed" every
 * cycle and the no-op write skip (`diffFieldsForWrite`) never fires. When
 * EITHER side is a date-only string, or the field is a known pg `date` column,
 * compare by calendar day (UTC, matching the codebase's UTC-naive timestamp
 * convention — see `.claude/rules/utc-naive-timestamp-normalization.md`)
 * instead of by exact epoch.
 */
const DATE_ONLY_FIELDS = new Set([
  'openDate',
  'closeDate',
  'allotmentDate',
  'listingDate',
  'listingDateHistorical',
]);

function isDateOnlyString(value: unknown): boolean {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

function toCalendarDayUTC(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const match = trimmed.match(/^\d{4}-\d{2}-\d{2}/);
    if (!match) return null;
    // Validate it actually parses as a real date (rejects e.g. "2026-13-40").
    const parsed = new Date(trimmed.length === 10 ? `${trimmed}T00:00:00Z` : trimmed);
    return Number.isNaN(parsed.getTime()) ? null : match[0];
  }
  return null;
}

/**
 * Round-3 M3: the WRITE gate's equality test. Deliberately STRICTER than
 * `normalization-engine.areEquivalent` (which tolerates 0.01 on numbers and
 * compares dates by calendar day only, both correct for provenance/conflict
 * reporting): for deciding whether the `ipos` row must be written,
 * 100.00 vs 100.01 IS a change and 09:00 vs 14:00 on the same date IS a
 * change. What is NOT a change is a pure representation difference — the pg
 * NUMERIC string "6800000000.00" against the JS number 6800000000, or a Date
 * against its own ISO string.
 */
export function valuesEqualForWrite(a: unknown, b: unknown, fieldName?: string): boolean {
  if (a === b) return true;
  if (isBlank(a) && isBlank(b)) return true;
  if (isBlank(a) !== isBlank(b)) return false;

  const isDateOnlyField =
    isDateOnlyString(a) || isDateOnlyString(b) || (fieldName !== undefined && DATE_ONLY_FIELDS.has(fieldName));
  if (isDateOnlyField) {
    const aDay = toCalendarDayUTC(a);
    const bDay = toCalendarDayUTC(b);
    if (aDay !== null || bDay !== null) {
      if (aDay === null || bDay === null) return false;
      return aDay === bDay;
    }
  }

  const aTime = toTimestamp(a);
  const bTime = toTimestamp(b);
  if (aTime !== null || bTime !== null) {
    if (aTime === null || bTime === null) return false;
    return aTime === bTime;
  }

  const aNum = toFiniteNumber(a);
  const bNum = toFiniteNumber(b);
  if (aNum !== null && bNum !== null) return aNum === bNum;
  if ((aNum !== null) !== (bNum !== null)) return false;

  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    // E-lead-manager-child-drift: a lead manager list is printed as filed, so a change of case or order is a correction.
    if (fieldName === 'leadManagers') return a.every((v, i) => (typeof v === 'string' ? v.trim() : JSON.stringify(v)) === (typeof b[i] === 'string' ? (b[i] as string).trim() : JSON.stringify(b[i])));
    const key = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : JSON.stringify(v));
    const sortedA = a.map(key).sort();
    const sortedB = b.map(key).sort();
    return sortedA.every((v, i) => v === sortedB[i]);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;

  if (typeof a === 'string' && typeof b === 'string') return a.trim() === b.trim();

  if (typeof a === 'object' && typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }

  return false;
}
