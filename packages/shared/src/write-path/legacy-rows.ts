import { checkSourceRow, type SourceRowInput } from './source-row';
import type { FieldCell } from './field-cell';
import type { WritePathIssue } from './error-codes';

// D23: an old locked IPO has one new source (Chittorgarh, read once) and its stored value kept as a
// LEGACY row. Match = confirmed, blank = filled from Chittorgarh, differ = review list, no automatic change.
export const LEGACY_FIELDS = ['lot_size', 'face_value', 'isin', 'allotment_date'] as const;
export type LegacyField = (typeof LEGACY_FIELDS)[number];
export type LegacyOutcome = 'CONFIRMED' | 'FILLED' | 'REVIEW' | 'NO_SOURCE' | 'BOTH_BLANK' | 'SOURCE_FAILED';

export type StoredValues = Partial<Record<LegacyField, string | number | null>>;
export const LEGACY_TOOL = 'legacy-rows-w9';
const LEGACY_REASON = 'Value stored before the write path existed, kept as a LEGACY row (D23).';

function blank(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

function comparable(field: LegacyField, v: unknown): string {
  const s = String(v).trim();
  if (field === 'lot_size' || field === 'face_value') return String(Number(s.replace(/,/g, '')));
  if (field === 'isin') return s.toUpperCase();
  return s;
}

export function sameValue(field: LegacyField, a: unknown, b: unknown): boolean {
  return comparable(field, a) === comparable(field, b);
}

export function classifyField(field: LegacyField, stored: unknown, cell: FieldCell | undefined): LegacyOutcome {
  if (cell?.status === 'FAILED') return 'SOURCE_FAILED';
  const stated = cell?.status === 'STATED' && !blank(cell.value);
  if (!stated) return blank(stored) ? 'BOTH_BLANK' : 'NO_SOURCE';
  if (blank(stored)) return 'FILLED';
  return sameValue(field, stored, cell!.value) ? 'CONFIRMED' : 'REVIEW';
}

// Indian market date (ist-timezone rule), not the UTC date.
function istDate(now: Date): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

export function buildLegacyRow(ipoId: string, stored: StoredValues, now: Date): SourceRowInput | null {
  const fields: SourceRowInput['fields'] = {};
  for (const f of LEGACY_FIELDS) {
    const v = stored[f];
    if (!blank(v)) fields[f] = { status: 'STATED', value: v, reason: LEGACY_REASON, tool: LEGACY_TOOL };
  }
  if (Object.keys(fields).length === 0) return null;
  return {
    ipoId, sourceType: 'LEGACY', link: `legacy://ipos/${ipoId}`, publishedDate: istDate(now),
    readAt: now.toISOString(), fields,
  };
}

export interface ReviewItem { field: LegacyField; stored: unknown; chittorgarh: unknown; quote: string | null }

export interface LegacyPlan {
  legacyRow: SourceRowInput | null;
  chittorgarhRow: SourceRowInput | null;
  /** PARTIAL when any field of the page read FAILED (D25), else OK. */
  chittorgarhReadStatus: 'OK' | 'PARTIAL';
  outcomes: Record<LegacyField, LegacyOutcome>;
  review: ReviewItem[];
  issues: WritePathIssue[];
}

export function planLegacyRows(input: {
  ipoId: string; stored: StoredValues; pageLink: string | null;
  cells: Partial<Record<LegacyField, FieldCell>> | null; now: Date;
}): LegacyPlan {
  const { ipoId, stored, pageLink, cells, now } = input;
  const outcomes = {} as Record<LegacyField, LegacyOutcome>;
  const review: ReviewItem[] = [];
  const issues: WritePathIssue[] = [];
  for (const f of LEGACY_FIELDS) {
    outcomes[f] = classifyField(f, stored[f], cells?.[f]);
    if (outcomes[f] === 'REVIEW') review.push({ field: f, stored: stored[f], chittorgarh: cells![f]!.value, quote: cells![f]!.quote ?? null });
  }
  let legacyRow = buildLegacyRow(ipoId, stored, now);
  if (legacyRow) {
    const c = checkSourceRow(legacyRow);
    if (c.ok === false) { issues.push(...c.issues); legacyRow = null; }
  }
  let chittorgarhRow: SourceRowInput | null = null;
  const chittorgarhReadStatus = cells && Object.values(cells).some((c) => c?.status === 'FAILED') ? 'PARTIAL' : 'OK';
  if (cells && pageLink) {
    // D23 "differ = review list, no automatic change": a value that differs from the stored one is NOT filed as a
    // source answer, so the resolver cannot pick it. A page that stated nothing is not filed either, so a failed
    // re-read can never overwrite an earlier good one.
    const filed = Object.fromEntries(Object.entries(cells).filter(([f]) => outcomes[f as LegacyField] !== 'REVIEW'));
    if (Object.values(filed).some((c) => c?.status === 'STATED')) {
      // Chittorgarh pages print no filing date, so the row says "date unknown" (D19) instead of a guess.
      const row: SourceRowInput = { ipoId, sourceType: 'CHITTORGARH', link: pageLink, dateUnknown: true, readAt: now.toISOString(), fields: filed as SourceRowInput['fields'] };
      const c = checkSourceRow(row);
      if (c.ok === true) chittorgarhRow = row;
      else issues.push(...c.issues);
    }
  }
  return { legacyRow, chittorgarhRow, chittorgarhReadStatus, outcomes, review, issues };
}
