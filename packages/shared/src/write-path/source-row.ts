import { z } from 'zod';
import type { WritePathIssue } from './error-codes';
import { checkFieldCell, fieldCellShape } from './field-cell';
import { checkWebCell, checkWebProvenance, isWebApiSource } from './fetch-provenance';
import { checkNewFieldValue } from './new-field-contract';
import { newFieldContext, type NewFieldContext } from './new-field-checks';
import { newField } from './new-field-registry';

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

// D55, D53: a STATED new page field also passes its contract shape and its write check. A web/API
// list has no quote per item; the row's link and read time are its provenance (D48).
export function checkNewFieldCell(name: string, cell: z.infer<typeof fieldCellShape>, url: string | null | undefined, readAt: string | null | undefined, context: NewFieldContext, flags: WritePathIssue[]): WritePathIssue | null {
  const type = context.sourceType ?? null;
  const spec = newField(name);
  const isList = spec?.shape === 'list' && cell.items !== undefined;
  const web = isWebApiSource(type) && cell.status === 'STATED';
  const provenance = !web
    ? checkFieldCell(name, cell)
    : isList
      ? (cell.items?.length ? checkWebProvenance(name, { sourceUrl: cell.pageLink ?? url, fetchedAt: readAt }) : { code: 'STATED_VALUE_MISSING' as const, field: name, message: `${name}: STATED needs items` })
      : checkWebCell(name, cell.value, cell.quote, { sourceUrl: cell.pageLink ?? url, fetchedAt: readAt });
  if (provenance || !spec || cell.status !== 'STATED') return provenance;
  const value = isList ? cell.items : cell.value;
  const found = checkNewFieldValue(spec, value, context);
  for (const f of found) if (f.severity === 'FLAG') flags.push({ code: 'WRITE_CHECK', field: name, message: f.message });
  const bad = found.find((i) => i.severity === 'REJECT');
  return bad ? { code: bad.code === 'CONTRACT_SHAPE' ? 'CONTRACT_SHAPE' : 'WRITE_CHECK', field: name, message: bad.message } : null;
}

type Cell = z.infer<typeof fieldCellShape>;

// An exchange prints its share count as one number or digits with commas; the field's contract names it the total.
const shareTotal = (name: string, value: unknown): { total: unknown } | null =>
  name === 'issue_size_shares' && (typeof value === 'number' || typeof value === 'string')
    ? { total: typeof value === 'string' ? Number(value.replace(/,/g, '')) : value }
    : null;

const blankValue = (v: unknown): boolean =>
  v === null || v === undefined || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && v.length === 0);

/**
 * The write check of one cell, by itself (requirement 5.3). A web value needs its link and read time (D48), a
 * document value its line and page number (D36), and every other status carries no value (D25).
 */
export function checkSourceCell(
  name: string,
  cell: Cell,
  row: { sourceType: SourceType | null; link?: string | null; readAt?: string | null },
  context: NewFieldContext = {},
  flags: WritePathIssue[] = []
): WritePathIssue | null {
  const type = row.sourceType;
  // D13 / D23: an ADMIN or LEGACY cell is justified by a stated reason, not by a quote from a document.
  if (type === 'ADMIN' || type === 'LEGACY') return checkAdminCell(name, cell);
  const stated = cell.status === 'STATED';
  if (stated && blankValue(cell.value) && blankValue(cell.items)) {
    return { code: 'STATED_VALUE_MISSING', field: name, message: `${name}: STATED needs a value` };
  }
  const total = stated && isWebApiSource(type) ? shareTotal(name, cell.value) : null;
  const checked = total ? { ...cell, value: total } : cell;
  const issue = checkNewFieldCell(name, checked, row.link, row.readAt, { ...context, sourceType: type }, flags);
  if (issue || !stated || !type || !DOCUMENT_SOURCE_TYPES.includes(type)) return issue;
  const located = cell.items?.length ? cell.items.every((i) => i.page) : !!cell.page;
  return located ? null : { code: 'STATED_LOCATION_MISSING', field: name, message: `${name}: a document value needs its page number` };
}

// The values read beside a cell, for its cross-checks. Money printed in another unit than rupees is left out.
function rowContext(fields: SourceRowInput['fields'], type: SourceType | null): NewFieldContext {
  const stated = Object.entries(fields)
    .filter(([, c]) => c.status === 'STATED' && (!c.unit || c.unit === 'RUPEE'))
    .map(([n, c]) => [n, shareTotal(n, c.value) ?? c.value] as const);
  return { ...newFieldContext(Object.fromEntries(stated)), sourceType: type };
}

const knownType = (value: string): SourceType | null =>
  (SOURCE_TYPES as readonly string[]).includes(value) ? (value as SourceType) : null;

/**
 * The row's cells, each checked alone, for a writer that must not lose an answer to one bad value: a refused
 * cell becomes FAILED with no value and the others stand.
 */
export function checkSourceCells(row: SourceRowInput): { fields: SourceRowInput['fields']; issues: WritePathIssue[] } {
  const type = knownType(row.sourceType);
  const context = rowContext(row.fields, type);
  const issues: WritePathIssue[] = [];
  const fields: SourceRowInput['fields'] = {};
  for (const [name, cell] of Object.entries(row.fields)) {
    const issue = checkSourceCell(name, cell, { sourceType: type, link: row.link, readAt: row.readAt }, context);
    if (!issue) {
      fields[name] = cell;
      continue;
    }
    issues.push(issue);
    fields[name] = { status: 'FAILED', errorCode: issue.code, reason: issue.message, ...(cell.readAt ? { readAt: cell.readAt } : {}) };
  }
  return { fields, issues };
}

export type SourceRowCheck =
  // flags: kept findings, for review (D62). Present only when there is one.
  | { ok: true; row: SourceRowInput; flags?: WritePathIssue[] }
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
  const type = knownType(row.sourceType);
  if (!type) add('SOURCE_TYPE_UNKNOWN', `unknown source type ${row.sourceType}`);
  if (!row.link?.trim()) add('SOURCE_LINK_MISSING', 'link missing');
  if (!row.publishedDate && !row.dateUnknown) add('SOURCE_DATE_MISSING', 'published date missing and not marked unknown');
  if (type && DOCUMENT_SOURCE_TYPES.includes(type) && !row.fingerprint) {
    add('SOURCE_FINGERPRINT_MISSING', 'document rows need a file fingerprint');
  }
  if (!row.readAt) add('SOURCE_READ_TIME_MISSING', 'read time missing');
  const flags: WritePathIssue[] = [];
  const context = rowContext(row.fields, type);
  for (const [name, cell] of Object.entries(row.fields)) {
    const issue = checkSourceCell(name, cell, { sourceType: type, link: row.link, readAt: row.readAt }, context, flags);
    if (issue) issues.push(issue);
  }
  return issues.length === 0 ? { ok: true, row, ...(flags.length ? { flags } : {}) } : { ok: false, issues };
}
