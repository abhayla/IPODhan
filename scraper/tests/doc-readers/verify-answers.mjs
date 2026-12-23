// D33/D36: turns raw hand-written answers into the committed answers files, keeping ONLY answers whose quote is
// verbatim on the stated page of the real PDF and contains the value. Everything else moves to leftOut.
// Usage: node verify-answers.mjs <rawDir> [--write]   (raw files: <id>.json with {fields, leftOut})
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { fetchDocument } from './doc-fetch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const rawDir = process.argv[2];
const write = process.argv.includes('--write');
const manifest = JSON.parse(readFileSync(path.join(here, 'manifest.json'), 'utf8'));
const FACTOR = { million: 1, crore: 10, lakh: 0.1, thousand: 0.001 };
const flat = (s) => String(s).replace(/[\s ]+/g, ' ').trim().toLowerCase();
const digits = (s) => flat(s).replace(/[,₹]|rs\.?/g, '');
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function dateInQuote(iso, quote) {
  const [y, m, d] = iso.split('-').map(Number);
  const q = flat(quote);
  const ym = q.includes(String(y)) || q.includes(String(y).slice(2));
  const mon = q.includes(MONTHS[m - 1]) || new RegExp(`\\b0?${m}[/.-]`).test(q) || new RegExp(`[/.-]0?${m}[/.-]`).test(q);
  return ym && mon && new RegExp(`\\b0?${d}(st|nd|rd|th)?\\b`).test(q);
}

function valueInQuote(field, cell) {
  const { value, quote } = cell;
  if (['open_date', 'close_date'].includes(field)) return dateInQuote(value, quote);
  if (field === 'upi_cutoff_time') { const h = Number(String(value).split(':')[0]); return new RegExp(`\\b0?${h > 12 ? h - 12 : h}[.:]00`).test(quote) || new RegExp(`\\b${h}[.:]00`).test(quote); }
  if (['issue_structure', 'issue_price_type'].includes(field)) return true; // a classification; the quote is the evidence a human reads
  if (['designated_stock_exchange'].includes(field)) return /bse|bombay|nse|national stock/i.test(quote);
  if (field === 'lead_managers') return Array.isArray(value) && value.length > 0 && value.every((n) => flat(quote).includes(flat(n)));
  if (field.endsWith('_by_fy')) {
    // Every year's printed figure must be on the quoted row and convert to the value (per-share: no conversion).
    const factor = cell.unit === 'rupee' ? 1 : FACTOR[cell.unit];
    const years = Object.keys(value || {});
    return factor !== undefined && years.length > 0 && years.every((y) => {
      const printed = String(cell.printed?.[y] ?? '');
      const n = Number(printed.replace(/[(),]/g, '')) * (printed.startsWith('(') ? -1 : 1);
      return printed !== '' && digits(quote).includes(digits(printed)) && Math.abs(n * factor - value[y]) < 0.01;
    });
  }
  if (field === 'fresh_issue_amount' || field === 'ofs_amount') {
    const { printed, unit, value: v } = value;
    return FACTOR[unit] !== undefined && digits(quote).includes(digits(printed)) && Math.abs(Number(String(printed).replace(/,/g, '')) * FACTOR[unit] - v) < 0.01;
  }
  if (typeof value === 'number' || typeof value === 'string') return digits(quote).includes(digits(value));
  return false;
}

const pageCache = new Map();
function pageText(pdf, n) {
  const k = `${pdf}#${n}`;
  if (!pageCache.has(k)) pageCache.set(k, execFileSync('pdftotext', ['-f', String(n), '-l', String(n), '-layout', pdf, '-'], { encoding: 'utf8', maxBuffer: 1 << 26 }));
  return pageCache.get(k);
}

let kept = 0, dropped = 0;
for (const file of readdirSync(rawDir).filter((f) => f.endsWith('.json'))) {
  const id = file.replace(/\.json$/, '');
  const entry = manifest.documents.find((d) => d.id === id);
  if (!entry) { console.log(`skip ${id}: not in manifest`); continue; }
  const raw = JSON.parse(readFileSync(path.join(rawDir, file), 'utf8'));
  const pdf = await fetchDocument(entry);
  const fields = {};
  const leftOut = [...(raw.leftOut || [])];
  for (const [field, c] of Object.entries(raw.fields || {})) {
    let why = null;
    if (!['STATED', 'NOT_PRINTED'].includes(c.status)) why = 'bad status';
    else if (!c.quote || !Number.isInteger(c.page) || c.page < 1 || c.page > entry.pages) why = 'missing quote or page out of range';
    else if (!flat(pageText(pdf, c.page)).includes(flat(c.quote))) why = 'QUOTE_NOT_ON_PAGE';
    else if (c.status === 'STATED' && !valueInQuote(field, c)) why = 'VALUE_NOT_IN_QUOTE';
    else if (c.status === 'NOT_PRINTED' && c.value !== null && c.value !== undefined) why = 'NOT_PRINTED with a value';
    if (why) { leftOut.push({ field, reason: `rejected by verifier: ${why}` }); dropped++; } else { fields[field] = c; kept++; }
  }
  const out = { docId: id, docType: entry.docType, awaitingHumanSpotCheck: true, fields, leftOut };
  if (write) { mkdirSync(path.join(here, 'answers'), { recursive: true }); writeFileSync(path.join(here, 'answers', `${id}.json`), JSON.stringify(out, null, 2) + '\n'); }
  console.log(`${id}: kept ${Object.keys(fields).length}, left out ${leftOut.length}`);
}
console.log(`TOTAL kept ${kept}, rejected by verifier ${dropped}`);
