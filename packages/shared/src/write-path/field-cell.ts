import { z } from 'zod';
import { quoteSupportsBoolean } from './boolean-quote';
import { quoteContainsDate } from './date-parse';
import type { WritePathIssue } from './error-codes';
import { newField } from './new-field-registry';

// D25: every source answer is exactly one of these. Only STATED may set or change a shown value.
export const FIELD_STATUSES = ['STATED', 'NOT_PRINTED', 'NOT_FOUND', 'FAILED'] as const;
export type FieldStatus = (typeof FIELD_STATUSES)[number];

// D36 rule 1: every field = status, value, quote, page. D33: exchange and Chittorgarh values
// carry a page link instead of a page number.
export const fieldCellShape = z.object({
  status: z.enum(FIELD_STATUSES),
  value: z.unknown().nullable().optional(),
  quote: z.string().nullable().optional(),
  page: z.number().int().positive().nullable().optional(),
  pageLink: z.string().url().nullable().optional(),
  errorCode: z.string().min(1).nullable().optional(),
  // When the source was really read for this value: a kept older value keeps its own (requirement 5.2).
  readAt: z.string().datetime({ offset: true }).nullable().optional(),
  // The unit a money value was printed in (requirement 5.5).
  unit: z.string().nullable().optional(),
  // ADMIN rows (D13) carry the tool's reason instead of a quote.
  reason: z.string().nullable().optional(),
  tool: z.string().nullable().optional(),
  // D55: a list or table answers with items, each carrying its own quote and page.
  items: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
});
export type FieldCell = z.infer<typeof fieldCellShape>;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/(?<=\d),(?=\d)/g, '')
    // PDF text can run a share count into its unit ("50,761equity shares").
    .replace(/(?<=\d)(?=equity\b)/g, ' ')
    .replace(/(\d+\.\d*?)0+(?!\d)/g, '$1')
    .replace(/(\d)\.(?!\d)/g, '$1')
    .replace(/₹|\brs\.?(?=\s*\d)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// A website is stored as https://host; a cover prints it as host or www.host, with or without its scheme.
// Only the host is compared, exactly: never inside an email address or a longer host.
function quoteContainsHost(host: string, quote: string): boolean {
  const bare = escapeRegExp(host.toLowerCase().replace(/^www\./, ''));
  const found = new RegExp(`(?<![a-z0-9.@-])(?:www\\.)?${bare}(?![a-z0-9-]|\\.[a-z0-9])`, 'i');
  return found.test(quote);
}

// D36 rules 3 and 6: the quote must contain the whole value, not a cut-off piece of it
// ("178" or "5" are not in "1,785"; "100" is not in "1,000"). Dates are stored as ISO and
// printed in many forms, so the quote must print the same calendar day in any accepted form.
export function quoteContainsValue(value: unknown, quote: string, field?: string): boolean {
  if (Array.isArray(value)) return value.every((item) => quoteContainsValue(item, quote, field));
  if (typeof value === 'string' && ISO_DATE.test(value)) return quoteContainsDate(value, quote);
  if (typeof value === 'boolean') return quoteSupportsBoolean(field, value, quote);
  if (typeof value !== 'number' && typeof value !== 'string') return false;
  if (typeof value === 'string') {
    const host = /^https?:\/\/([a-z0-9][a-z0-9.-]*)\/?$/i.exec(value.trim())?.[1];
    if (host) return quoteContainsHost(host, quote);
  }
  const text = String(value);
  const needle = normalise(text);
  if (!needle) return false;
  const whole = new RegExp(`(?<![a-z0-9.])${escapeRegExp(needle)}(?![a-z0-9]|\\.\\d)`);
  if (whole.test(normalise(quote))) return true;
  // Filings print a loss as (12.50). Brackets stand for a minus sign, never the other way round.
  return needle.startsWith('-') && new RegExp(`\\(\\s*${escapeRegExp(needle.slice(1))}\\s*%?\\s*\\)`).test(normalise(quote));
}

// A new page field whose one value has named parts (issue size in shares): each stated part is quoted.
function partsInQuote(value: Record<string, unknown>, quote: string): boolean {
  const parts = Object.values(value).filter((v) => v !== null && v !== undefined);
  return parts.length > 0 && parts.every((v) => quoteContainsValue(v, quote));
}

function hasValue(value: unknown): boolean {
  return value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0);
}

// D55, D36 r2-r3 for a list field: every item is quoted and located, and its quoted keys are in the quote.
function checkListCell(field: string, cell: FieldCell, quotedKeys: readonly string[]): WritePathIssue | null {
  const issue = (code: WritePathIssue['code'], message: string): WritePathIssue => ({ code, field, message });
  if (!cell.items?.length) return issue('STATED_VALUE_MISSING', `${field}: STATED needs items`);
  for (const [i, item] of cell.items.entries()) {
    const { quote, page, pageLink } = item as { quote?: unknown; page?: unknown; pageLink?: unknown };
    if (typeof quote !== 'string' || !quote.trim()) return issue('STATED_QUOTE_MISSING', `${field}[${i}]: needs a quote`);
    if (!page && !pageLink) return issue('STATED_LOCATION_MISSING', `${field}[${i}]: needs a page number or page link`);
    for (const key of quotedKeys) {
      const value = item[key];
      if (value === null || value === undefined) continue;
      if (!quoteContainsValue(value, quote)) return issue('VALUE_NOT_IN_QUOTE', `${field}[${i}].${key}: value is not in its quote`);
    }
  }
  return null;
}

/** A document figure a derived value was calculated from, with the line that prints it and its page. */
export interface DerivedInput {
  value: unknown;
  quote: string;
  page: number;
}

// The only `ipos` claims the documents door calculates instead of reading from one line: the rupee
// issue size (sum of the printed legs x the stated unit), and the exchanges and board named by the
// listing sentence. Every other column needs its own quote, whatever evidence a door hands in.
const DERIVED_CHECKS: Readonly<Record<string, (value: unknown, inputs: readonly DerivedInput[], scale: number) => boolean>> = {
  issueSize: (value, inputs, scale) => {
    const sum = inputs.reduce((total, i) => total + Number(i.value), 0);
    return sum > 0 && scale > 0 && Math.abs(sum * scale - Number(value)) <= 1;
  },
  listingExchange: (value, inputs) => {
    const named = [/\bBSE\b|Bombay\s+Stock\s+Exchange/i, /\bNSE\b|National\s+Stock\s+Exchange/i].map((re) =>
      inputs.some((i) => re.test(i.quote))
    );
    if (value === 'BOTH') return named[0] && named[1];
    return (value === 'BSE' && named[0] && !named[1]) || (value === 'NSE' && named[1] && !named[0]);
  },
  segment: (value, inputs) => {
    const sme = inputs.some((i) => /\bSME\b|\bEmerge\b/i.test(i.quote));
    return value === (sme ? 'SME' : 'MAINBOARD');
  },
};

export function isDerivedField(field: string): boolean {
  return Object.prototype.hasOwnProperty.call(DERIVED_CHECKS, field);
}

/** A derived value stands on its inputs: each is quoted and located, and they give the value. */
export function checkDerivedCell(field: string, value: unknown, inputs: readonly DerivedInput[], scale = 1): WritePathIssue | null {
  const issue = (code: WritePathIssue['code'], message: string): WritePathIssue => ({ code, field, message });
  if (!inputs.length || inputs.some((i) => !i.quote?.trim())) return issue('STATED_QUOTE_MISSING', `${field}: a derived value needs quoted inputs`);
  if (inputs.some((i) => !i.page)) return issue('STATED_LOCATION_MISSING', `${field}: every input needs a page number`);
  const quoted = inputs.every((i) => quoteContainsValue(i.value, i.quote));
  if (!quoted || !DERIVED_CHECKS[field](value, inputs, scale)) {
    return issue('VALUE_NOT_IN_QUOTE', `${field}: value does not follow from its quoted inputs`);
  }
  return null;
}

// D36 rules 2, 3, 5: reject, never auto-correct. Returns the issue, or null when the cell is clean.
export function checkFieldCell(field: string, cell: FieldCell): WritePathIssue | null {
  const issue = (code: WritePathIssue['code'], message: string): WritePathIssue => ({ code, field, message });
  if (cell.status !== 'STATED') {
    if (hasValue(cell.value) || hasValue(cell.items)) {
      return issue('NON_STATED_HAS_VALUE', `${field}: status ${cell.status} must have an empty value`);
    }
    if (cell.status === 'FAILED' && !cell.errorCode) {
      return issue('FAILED_CODE_MISSING', `${field}: a FAILED field needs an error code`);
    }
    return null;
  }
  const spec = newField(field);
  if (spec?.shape === 'list' && cell.items !== undefined) return checkListCell(field, cell, spec.quotedKeys ?? []);
  if (!hasValue(cell.value)) return issue('STATED_VALUE_MISSING', `${field}: STATED needs a value`);
  if (!cell.quote?.trim()) return issue('STATED_QUOTE_MISSING', `${field}: STATED needs a quote`);
  if (!cell.page && !cell.pageLink) {
    return issue('STATED_LOCATION_MISSING', `${field}: STATED needs a page number or page link`);
  }
  const parts = spec && typeof cell.value === 'object' && !Array.isArray(cell.value) ? (cell.value as Record<string, unknown>) : null;
  if (!(parts ? partsInQuote(parts, cell.quote) : quoteContainsValue(cell.value, cell.quote, field))) {
    return issue('VALUE_NOT_IN_QUOTE', `${field}: value is not in its quote`);
  }
  return null;
}
