import { quoteContainsValue, type FieldEvidence } from '@ipodhan/shared/write-path';
import { parseFilingUnit, toRupees } from './filing-persister.js';
import { readListingSentence } from './listing-sentence.js';
import { FILING_CLEARABLE_COLUMNS, mappedField } from './filing-clearable-columns.js';
import type { ExtractedField } from './filing-persister.js';

// D36: a value read from an offer document is written with the quote that prints it and its page.
// The extractor records the page of every value but not the sentence, so the quote is taken here,
// from the page text the extractor already returned, and only when it really contains the value.
interface EvidenceSource {
  fields: Record<string, ExtractedField>;
  unit?: string | null;
  page_texts?: Array<[number, string | null]> | null;
}

const MAX_QUOTE = 400;
// Written through their own writer, so not in the one-to-one clearable list.
const EXTRA_FIELDS: Record<string, string> = { companyWebsite: 'company_website' };

export function quoteWindows(text: string): string[] {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    if (i + 1 < lines.length) out.push(`${lines[i]} ${lines[i + 1]}`);
    if (i + 2 < lines.length) out.push(`${lines[i]} ${lines[i + 1]} ${lines[i + 2]}`);
  }
  return out;
}

// One field's quote on one page. A list is quoted by the line that prints each name (names sit on
// separate lines of a cover); a long text is its own quote, uncut, when the page prints all of it.
function quoteOnPage(value: unknown, text: string, column: string): string | undefined {
  const windows = quoteWindows(text);
  const find = (v: unknown) => windows.find((w) => quoteContainsValue(v, w, column));
  if (Array.isArray(value)) {
    const lines = value.map(find);
    if (!value.length || lines.some((l) => !l)) return undefined;
    return [...new Set(lines)].join(' … ');
  }
  const short = find(value);
  if (short) return short.slice(0, MAX_QUOTE);
  return typeof value === 'string' && quoteContainsValue(value, text, column) ? value : undefined;
}

type PageTexts = Map<number, string>;

// The first page of a field that prints `value`, as a quote with the page a reader turns to
// (the extractor counts pages from zero; document-page-text.ts).
function fieldQuote(field: ExtractedField, value: unknown, texts: PageTexts, column: string): { quote: string; page: number } | undefined {
  const pages = [...new Set([...(field.pages ?? []), ...(field.page === null || field.page === undefined ? [] : [field.page])])];
  for (const idx of pages) {
    const quote = quoteOnPage(value, texts.get(idx) ?? '', column);
    if (quote) return { quote, page: idx + 1 };
  }
  return undefined;
}

// The printed total, else the two legs: the same figures the persister adds up.
const issueSizeInputs = (): readonly (readonly string[])[][] => [
  [['total_offer_amount_at_cap']],
  [[mappedField('ipo_details', 'freshIssue')], ['ofs_amount_at_cap', 'ofs_amount']],
];

function issueSizeEvidence(extraction: EvidenceSource, value: unknown, texts: PageTexts): FieldEvidence | undefined {
  const unit = parseFilingUnit(extraction.unit);
  if (unit === null) return undefined;
  for (const legs of issueSizeInputs()) {
    const fields = legs.map((names) => names.map((n) => extraction.fields[n]).find((f) => typeof f?.value === 'number'));
    if (fields.some((f) => !f)) continue;
    // A leg the document states as nil has no figure to quote and adds nothing.
    const inputs = (fields as ExtractedField[])
      .filter((f) => f.value !== 0)
      .map((f) => {
        const found = fieldQuote(f, f.value, texts, 'issueSize');
        return found ? { value: f.value, ...found } : undefined;
      });
    if (inputs.length > 0 && inputs.every((i) => i !== undefined)) {
      return { derivedFrom: inputs as NonNullable<FieldEvidence['derivedFrom']>, scale: toRupees(1, unit) };
    }
  }
  return undefined;
}

function listingEvidence(extraction: EvidenceSource): FieldEvidence | undefined {
  const read = readListingSentence(extraction.page_texts);
  if (read.kind !== 'STATED' || read.sentence.page === null) return undefined;
  const { sentence, page } = read.sentence;
  return { derivedFrom: [{ value: sentence, quote: sentence, page: page + 1 }] };
}

/**
 * Quote and page for each column of `tableName` in `values` that maps one-to-one to an extractor field.
 * A calculated column (issue size, exchanges, board) carries the quoted figures it was calculated from.
 * Anything with no page, no page text or no line that prints it gets no entry, so the gate still
 * counts it: nothing is ever given a made-up quote.
 */
export function filingEvidence(extraction: EvidenceSource, values: Record<string, unknown>, tableName = 'ipos'): Record<string, FieldEvidence> {
  const out: Record<string, FieldEvidence> = {};
  const texts = new Map<number, string>();
  for (const entry of extraction.page_texts ?? []) {
    if (Array.isArray(entry) && typeof entry[0] === 'number' && typeof entry[1] === 'string') texts.set(entry[0], entry[1]);
  }
  for (const [column, value] of Object.entries(values)) {
    if (value === null || value === undefined) continue;
    if (tableName === 'ipos' && (column === 'issueSize' || column === 'listingExchange' || column === 'segment')) {
      const derived = column === 'issueSize' ? issueSizeEvidence(extraction, value, texts) : listingEvidence(extraction);
      if (derived) out[column] = derived;
      continue;
    }
    const map = FILING_CLEARABLE_COLUMNS.find((c) => c.tableName === tableName && c.column === column);
    const extractorField = map?.extractorField ?? (tableName === 'ipos' ? EXTRA_FIELDS[column] : undefined);
    const field = extractorField ? extraction.fields[extractorField] : undefined;
    if (!field) continue;
    const found = fieldQuote(field, value, texts, column);
    if (found) out[column] = found;
  }
  return out;
}

/** The cover line that prints the issuer's website, as the quote and page 1 (the cover) for the write gate. */
export function coverWebsiteEvidence(coverText: string, site: string): FieldEvidence | undefined {
  try {
    const quote = quoteWindows(coverText).find((w) => quoteContainsValue(site, w, 'companyWebsite'));
    return quote ? { quote: quote.slice(0, MAX_QUOTE), page: 1 } : undefined;
  } catch {
    return undefined;
  }
}

/** Evidence is log-only context for the gate; a failure to build it must never fail a document write. */
export function safeFilingEvidence(extraction: EvidenceSource, values: Record<string, unknown>, tableName = 'ipos'): Record<string, FieldEvidence> {
  try {
    return filingEvidence(extraction, values, tableName);
  } catch {
    return {};
  }
}
