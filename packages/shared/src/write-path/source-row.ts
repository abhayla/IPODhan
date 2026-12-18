import { z } from 'zod';
import type { WritePathIssue } from './error-codes';
import { checkFieldCell, fieldCellShape } from './field-cell';
import { checkWebCell, isWebApiSource } from './fetch-provenance';

// D35: the allowed source types of a source row.
export const SOURCE_TYPES = [
  'NSE', 'BSE', 'DRHP', 'RHP', 'ADVERT', 'CORRIGENDUM', 'ADDENDUM', 'PROSPECTUS',
  'ANCHOR_REPORT', 'CHITTORGARH', 'ADMIN', 'LEGACY',
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

// Documents carry a file fingerprint; exchange, Chittorgarh and admin rows do not.
export const DOCUMENT_SOURCE_TYPES: readonly SourceType[] = [
  'DRHP', 'RHP', 'ADVERT', 'CORRIGENDUM', 'ADDENDUM', 'PROSPECTUS', 'ANCHOR_REPORT',
];

export const sourceRowShape = z.object({
  ipoId: z.string().uuid().nullable().optional(),
  sourceType: z.string(),
  link: z.string().nullable().optional(),
  publishedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  dateUnknown: z.boolean().optional(),
  fingerprint: z.string().nullable().optional(),
  coverCin: z.string().nullable().optional(),
  readAt: z.string().datetime({ offset: true }).nullable().optional(),
  fields: z.record(z.string(), fieldCellShape),
});
export type SourceRowInput = z.infer<typeof sourceRowShape>;

function checkAdminCell(field: string, cell: z.infer<typeof fieldCellShape>): WritePathIssue | null {
  if (cell.status !== 'STATED' || cell.value === null || cell.value === undefined) {
    return { code: 'STATED_VALUE_MISSING', field, message: `${field}: an ADMIN or LEGACY cell states a value` };
  }
  if ((cell.reason ?? '').trim().length < 15) {
    return { code: 'STATED_QUOTE_MISSING', field, message: `${field}: an ADMIN or LEGACY cell needs a reason (D13, D23)` };
  }
  return null;
}

export type SourceRowCheck =
  | { ok: true; row: SourceRowInput }
  | { ok: false; issues: WritePathIssue[] };

// D35 layer 1: a row is rejected unless it has an IPO match, a known type, a link, a published
// date (or an explicit "date unknown" per D19), a fingerprint for documents, and a read time.
// Every field cell is then checked (D36). Nothing is corrected; rejected rows save nothing.
export function checkSourceRow(raw: unknown): SourceRowCheck {
  const parsed = sourceRowShape.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      issues: [{ code: 'SOURCE_SHAPE_INVALID', message: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }],
    };
  }
  const row = parsed.data;
  const issues: WritePathIssue[] = [];
  const add = (code: WritePathIssue['code'], message: string) => issues.push({ code, message });
  if (!row.ipoId) add('SOURCE_IPO_UNMATCHED', 'no IPO match (D12)');
  const type = (SOURCE_TYPES as readonly string[]).includes(row.sourceType) ? (row.sourceType as SourceType) : null;
  if (!type) add('SOURCE_TYPE_UNKNOWN', `unknown source type ${row.sourceType}`);
  if (!row.link?.trim()) add('SOURCE_LINK_MISSING', 'link missing');
  if (!row.publishedDate && !row.dateUnknown) add('SOURCE_DATE_MISSING', 'published date missing and not marked unknown');
  if (type && DOCUMENT_SOURCE_TYPES.includes(type) && !row.fingerprint) {
    add('SOURCE_FINGERPRINT_MISSING', 'document rows need a file fingerprint');
  }
  if (!row.readAt) add('SOURCE_READ_TIME_MISSING', 'read time missing');
  for (const [name, cell] of Object.entries(row.fields)) {
    // D13 / D23: an ADMIN or LEGACY cell is justified by a stated reason, not by a quote from a document.
    // D48: NSE, BSE and Chittorgarh rows are web/API reads; the row's own link + read time are their provenance.
    const issue = type === 'ADMIN' || type === 'LEGACY'
      ? checkAdminCell(name, cell)
      : isWebApiSource(type) && cell.status === 'STATED'
        ? checkWebCell(name, cell.value, cell.quote, { sourceUrl: cell.pageLink ?? row.link, fetchedAt: row.readAt })
        : checkFieldCell(name, cell);
    if (issue) issues.push(issue);
  }
  return issues.length === 0 ? { ok: true, row } : { ok: false, issues };
}
