import * as cheerio from 'cheerio';
import { checkFieldCell, type FieldCell, type LegacyField } from '@ipodhan/shared/write-path';
import {
  extractAllotmentDateFromDetailHtml,
  extractFaceValueFromDetailHtml,
  extractIsinFromDetailHtml,
  extractLotSizeFromDetailHtml,
} from './chittorgarh-detail-fields.js';

// D23 / D36: reads the five legacy-comparison fields of one Chittorgarh detail page into field
// cells. A value without a printed quote on the page is NOT_FOUND, never kept on trust.
const LABELS: Record<LegacyField, RegExp> = {
  lot_size: /Lot Size/g,
  face_value: /Face Value/g,
  isin: /ISIN/g,
  allotment_date: /Allotment/g,
};

export function pageText(html: string): string {
  const $ = cheerio.load(html);
  $('script, style').remove();
  // A space replaces every tag, so "Lot Size</a><span>1,600" does not read as "Lot Size1,600".
  const spaced = ($.root().html() ?? '').replace(/<[^>]*>/g, ' ');
  return cheerio.load(`<p>${spaced}</p>`)('p').text().replace(/\s+/g, ' ');
}

function candidateQuotes(text: string, label: RegExp): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(label)) out.push(text.slice(m.index!, m.index! + 140).trim());
  return out;
}

export function readChittorgarhCells(html: string, pageLink: string): Partial<Record<LegacyField, FieldCell>> {
  const text = pageText(html);
  const values: Record<LegacyField, string | number | null> = {
    lot_size: extractLotSizeFromDetailHtml(html),
    face_value: extractFaceValueFromDetailHtml(html),
    isin: extractIsinFromDetailHtml(html),
    allotment_date: extractAllotmentDateFromDetailHtml(html),
  };
  const cells: Partial<Record<LegacyField, FieldCell>> = {};
  for (const f of Object.keys(values) as LegacyField[]) {
    const value = values[f];
    if (value === null) { cells[f] = { status: 'NOT_FOUND', value: null }; continue; }
    const stated = candidateQuotes(text, LABELS[f])
      .map((quote): FieldCell => ({ status: 'STATED', value, quote, pageLink }))
      .find((c) => checkFieldCell(f, c) === null);
    // A value the extractor found but the page text does not back with a quote is a failed read (D36 rule 5), not silence.
    cells[f] = stated ?? { status: 'FAILED', value: null, errorCode: 'VALUE_NOT_IN_QUOTE' };
  }
  return cells;
}

// A page that could not be fetched or read: every field FAILED with the cause, never "states nothing" (D25).
export function failedCells(errorCode: string): Partial<Record<LegacyField, FieldCell>> {
  return Object.fromEntries((Object.keys(LABELS) as LegacyField[]).map((f) => [f, { status: 'FAILED', value: null, errorCode } as FieldCell]));
}
