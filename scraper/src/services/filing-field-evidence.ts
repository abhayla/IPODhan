import { quoteContainsValue, type FieldEvidence } from '@ipodhan/shared/write-path';
import { FILING_CLEARABLE_COLUMNS } from './filing-clearable-columns.js';
import type { ExtractedField } from './filing-persister.js';

// D36: a value read from an offer document is written with the quote that prints it and its page.
// The extractor records the page of every value but not the sentence, so the quote is taken here,
// from the page text the extractor already returned, and only when it really contains the value.
interface EvidenceSource {
  fields: Record<string, ExtractedField>;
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

/**
 * Quote and page for each `ipos` column in `values` that maps one-to-one to an extractor field.
 * A column with no page, no page text or no line that prints the stored value gets no entry, so the
 * gate still counts it (a derived value such as a rupee total is never given a made-up quote).
 */
export function filingEvidence(extraction: EvidenceSource, values: Record<string, unknown>): Record<string, FieldEvidence> {
  const out: Record<string, FieldEvidence> = {};
  const texts = new Map<number, string>();
  for (const entry of extraction.page_texts ?? []) {
    if (Array.isArray(entry) && typeof entry[0] === 'number' && typeof entry[1] === 'string') texts.set(entry[0], entry[1]);
  }
  for (const [column, value] of Object.entries(values)) {
    const map = FILING_CLEARABLE_COLUMNS.find((c) => c.tableName === 'ipos' && c.column === column);
    const extractorField = map?.extractorField ?? EXTRA_FIELDS[column];
    const field = extractorField ? extraction.fields[extractorField] : undefined;
    if (!field || value === null || value === undefined) continue;
    const pages = [...new Set([...(field.pages ?? []), ...(field.page === null || field.page === undefined ? [] : [field.page])])];
    for (const idx of pages) {
      const quote = quoteOnPage(value, texts.get(idx) ?? '', column);
      if (quote) {
        // The extractor counts pages from zero; the stored page is the one a reader turns to (document-page-text.ts).
        out[column] = { quote, page: idx + 1 };
        break;
      }
    }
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
export function safeFilingEvidence(extraction: EvidenceSource, values: Record<string, unknown>): Record<string, FieldEvidence> {
  try {
    return filingEvidence(extraction, values);
  } catch {
    return {};
  }
}
