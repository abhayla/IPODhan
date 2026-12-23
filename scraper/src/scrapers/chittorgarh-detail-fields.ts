import { scaleToRupees, RUPEES_PER_CRORE } from '../utils/rupee-amount.js';
import { kpiColumns } from './chittorgarh-kpi-column.js';
import { isinCheckDigitValid } from './isin-check-digit.js';
import logger from '../utils/logger.js';
/**
 * Pure extractors for the Chittorgarh per-IPO detail page (#8 data-completeness).
 *
 * The bulk Chittorgarh JSON reports do NOT carry lot size — it lives only on the
 * per-IPO detail page (`/ipo/<slug>/<id>/`), rendered as:
 *   <a title="Lot Size" ...>Lot Size</a></span></td>
 *   <td class="text-end"><span class="text-end">400 Shares</span></td>
 *
 * These are pure (html -> value) functions so they unit-test without network and
 * carry an output-plausibility gate: a value outside the domain-sane range is
 * rejected (returns null) rather than persisted.
 */
/** Plausible application-lot bounds for an Indian IPO (mainboard + SME). */
const MIN_LOT = 1;
const MAX_LOT = 1_000_000;

/**
 * Extract the application lot size (shares per lot) from a Chittorgarh detail
 * page. Returns null when not found or implausible. A lot of exactly 1 is
 * rejected (it is the known "lot size unknown" placeholder, mirroring
 * validateLotSize in the scraper validators).
 */
export function extractLotSizeFromDetailHtml(html: string): number | null {
  if (!html) return null;

  // Anchor on the "Lot Size" label, then take the nearest "<N> Shares" value
  // that follows it within the same detail row.
  const m = html.match(/Lot\s*Size\s*<\/a>[\s\S]{0,160}?([\d,]+)\s*Shares/i)
    // Fallback: label without the keyword-popup anchor wrapper.
    ?? html.match(/Lot\s*Size[\s\S]{0,120}?([\d,]+)\s*Shares/i);
  if (!m) return null;

  const lot = parseInt(m[1].replace(/,/g, ''), 10);
  if (!Number.isFinite(lot)) return null;
  if (lot <= MIN_LOT || lot > MAX_LOT) return null; // reject 1 and absurd values
  return lot;
}

/**
 * Extract the IPO registrar from a Chittorgarh detail page. The value is rendered
 * under the "IPO Registrar" heading as:
 *   <a ... class="registrar-name" href="/report/ipo-registrar-review/...">Kfin Technologies Ltd.</a>
 * Returns the whitespace-normalized name, or null when absent/implausible. The
 * report-link variants ("Registrar- List of Issues Managed") are NOT the value
 * and are deliberately not matched (the class="registrar-name" anchor is unique).
 */
export function extractRegistrarFromDetailHtml(html: string): string | null {
  if (!html) return null;

  const m = html.match(/class="registrar-name"[^>]*>([^<]+)<\/a>/i);
  if (!m) return null;

  const name = m[1]
    .replace(/\s+/g, ' ')
    // Fix the common missing-space smell Chittorgarh renders ("Pvt.Ltd." ->
    // "Pvt. Ltd.") so the displayed registrar is canonical (#8 registrar norm).
    .replace(/\bPvt\.(?=[A-Za-z])/g, 'Pvt. ')
    .trim();
  // Plausibility: a real registrar name has letters and a sane length; reject
  // empty, numeric-only, or boilerplate placeholders.
  if (name.length < 3 || name.length > 120) return null;
  if (!/[A-Za-z]/.test(name)) return null;
  if (/^(n\/?a|tbd|tba|-+)$/i.test(name)) return null;
  return name;
}

// ============================================================================
// C3b — financials / peers / objectives from the same Chittorgarh detail page.
//
// The detail page renders three more tables we extract deterministically (NO
// LLM): the restated "Company Financials" table (id="financialTable"), the KPI
// + valuation tables (under the "Key Performance Indicator" heading), the
// "Objects of the Issue" table (id="ObjectiveIssue"), and the peer-comparison
// table (id="analysisTable", which lives inside the Next.js RSC stream and is
// HTML-entity-escaped). Every numeric field passes a domain-plausibility gate:
// a value outside its sane bound is dropped (left NULL), never persisted/guessed.
// ============================================================================

/**
 * Domain-sane bounds for each extracted numeric field. Single source of truth —
 * the field-priority-matrix entries (Stage B) reference these same numbers so
 * the extraction gate and the conflict-resolution validation never drift.
 *
 * Units: rupee-crore amounts as published by Chittorgarh; ratios as plain
 * numbers; percentages as plain percent values. Profit/EBITDA/net-worth/reserves
 * MAY be negative (real losses); revenue/income/assets/borrowing MUST be >= 0.
 */
export const FINANCIAL_FIELD_BOUNDS = {
  revenue: { min: 0, max: 5_000_000 },
  totalIncome: { min: 0, max: 5_000_000 },
  profit: { min: -5_000_000, max: 5_000_000 },
  ebitda: { min: -5_000_000, max: 5_000_000 },
  netWorth: { min: -5_000_000, max: 5_000_000 },
  reservesAndSurplus: { min: -5_000_000, max: 5_000_000 },
  totalAssets: { min: 0, max: 50_000_000 },
  totalBorrowing: { min: 0, max: 50_000_000 },
  eps: { min: -100_000, max: 100_000 },
  peRatio: { min: 0, max: 100_000 },
  roe: { min: -100, max: 300 },
  ronw: { min: -100, max: 300 },
  debtToEquity: { min: 0, max: 1_000 },
  promoterHolding: { min: 0, max: 100 },
  marketCap: { min: 0, max: 50_000_000 },
  objectiveAmount: { min: 0, max: 1_000_000 },
} as const;

/** Fiscal-year slots the schema's per-FY columns can hold (revenue/profit/etc.). */
const FY_SLOTS = [2022, 2023, 2024] as const;

/** Financial fields the detail page can yield (mirrors ScrapedFinancialData, no ipoId). */
export interface ExtractedFinancials {
  revenueFy2022?: number;
  revenueFy2023?: number;
  revenueFy2024?: number;
  profitFy2022?: number;
  profitFy2023?: number;
  profitFy2024?: number;
  ebitdaFy2022?: number;
  ebitdaFy2023?: number;
  ebitdaFy2024?: number;
  totalIncomeFy2022?: number;
  totalIncomeFy2023?: number;
  totalIncomeFy2024?: number;
  netWorth?: number;
  reservesAndSurplus?: number;
  totalAssets?: number;
  totalBorrowing?: number;
  eps?: number;
  preIpoEps?: number;
  postIpoEps?: number;
  peRatio?: number;
  roe?: number;
  ronw?: number;
  debtToEquity?: number;
  promoterHoldingPreIssue?: number;
  promoterHoldingPostIssue?: number;
  marketCap?: number;
}

/** A peer-comparison row as published in the detail page's peer table. */
export interface ExtractedPeer {
  companyName: string;
  eps?: number;
  dilutedEps?: number;
  nav?: number;
  peRatio?: number;
  ronw?: number;
}

/** An object-of-issue line (matches the IPOObjective schema interface). */
export interface ExtractedObjective {
  sno: number;
  description: string;
  amount: number | null;
}

type Bound = { min: number; max: number };

/** Return v when finite and within [min,max], else null (the plausibility gate). */
function gate(v: number | null, b: Bound): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  if (v < b.min || v > b.max) return null;
  return v;
}

/** Strip HTML tags/comments and collapse whitespace to a plain text value. */
function stripTags(s: string): string {
  return String(s)
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse a Chittorgarh-formatted number: strips ₹, thousands separators, "Cr.",
 * "%", and "(x)"; maps "(12.3)" accounting-negatives to -12.3; treats blank,
 * "-", "[●]", and "N/A" as absent (null).
 */
function parseFinancialNumber(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  let s = stripTags(String(raw))
    .replace(/₹/g, '')
    .replace(/,/g, '')
    .replace(/cr\.?/gi, '')
    .replace(/%/g, '')
    .replace(/\(x\)/gi, '')
    .trim();
  let neg = false;
  const paren = s.match(/^\((.+)\)$/);
  if (paren) {
    neg = true;
    s = paren[1].trim();
  }
  if (s === '' || /^[-–—]$/.test(s) || /^\[?[•●]\]?$/.test(s) || /^n\/?a$/i.test(s)) return null;
  const n = parseFloat(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

/** Extract the inner text of every <td>/<th> cell in a table row, in order. */
function rowCells(tr: string): string[] {
  return [...tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => stripTags(m[1]));
}

/** All <tr> blocks inside the table's <tbody> (falls back to the whole table). */
function tbodyRows(tableHtml: string): string[] {
  const body = tableHtml.match(/<tbody[\s\S]*?<\/tbody>/i)?.[0] ?? tableHtml;
  return body.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
}

/** Grab a complete <table>…</table> by its id attribute. */
function getTableById(html: string, id: string): string {
  const m = html.match(new RegExp(`<table[^>]*id=['"]${id}['"][\\s\\S]*?<\\/table>`, 'i'));
  return m ? m[0] : '';
}

/**
 * The peer table is delivered inside the Next.js RSC stream where HTML is
 * unicode-escaped — sometimes double-escaped (`\\u003c`). Collapse double
 * backslashes, then decode the escapes we care about, so the same id/cell
 * regexes work on it.
 */
function unescapeRscHtml(html: string): string {
  return html
    .replace(/\\\\/g, '\\')
    .replace(/\\u003c/gi, '<')
    .replace(/\\u003e/gi, '>')
    .replace(/\\u0026amp;/gi, '&')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u0027/gi, "'")
    .replace(/\\u002f/gi, '/')
    .replace(/\\"/g, '"');
}

/** Map a financial-table header cell ("31 Mar 2024", "Mar 31, 2024") to its fiscal year. */
function headerFiscalYear(headerCell: string): number | null {
  const m = headerCell.match(/Mar\D*?(20\d{2})|(20\d{2})\D*?Mar/i);
  if (!m) return null;
  const y = parseInt(m[1] ?? m[2], 10);
  return Number.isFinite(y) ? y : null;
}

/**
 * Extract financials/KPIs/valuation from a Chittorgarh detail page. Returns only
 * the fields actually found and domain-sane; returns null when none are present.
 * Per-FY P&L (revenue/profit/EBITDA/total-income) is mapped by the column's TRUE
 * fiscal year — a 2025-ending column is NOT mislabelled into an FY2024 slot
 * (honesty: never fabricate a year). Balance-sheet snapshots (net worth, assets,
 * borrowing, reserves) take the most-recent reported column.
 */
export function extractFinancialsFromDetailHtml(html: string): ExtractedFinancials | null {
  if (!html) return null;
  const out: ExtractedFinancials = {};
  const setIf = (key: keyof ExtractedFinancials, v: number | null) => {
    if (v != null) out[key] = v;
  };

  // ---- Restated "Company Financials" table (per-fiscal-year P&L + balance sheet) ----
  const finTable = getTableById(html, 'financialTable');
  if (finTable) {
    const headRow = finTable.match(/<thead[\s\S]*?<\/thead>/i)?.[0] ?? '';
    const headCells = rowCells(headRow);
    const colYears = headCells.slice(1).map(headerFiscalYear); // aligned with data cells

    const setPerFy = (prefix: 'revenue' | 'profit' | 'ebitda' | 'totalIncome', vals: string[], b: Bound) => {
      vals.forEach((cell, i) => {
        const year = colYears[i];
        if (year && (FY_SLOTS as readonly number[]).includes(year)) {
          const n = gate(parseFinancialNumber(cell), b);
          if (n != null) (out as Record<string, number>)[`${prefix}Fy${year}`] = n;
        }
      });
    };

    for (const tr of tbodyRows(finTable)) {
      const cells = rowCells(tr);
      if (cells.length < 2) continue;
      const label = cells[0].toLowerCase();
      const vals = cells.slice(1);
      const leftmost = parseFinancialNumber(vals[0]); // most-recent reported column

      if (/total\s*income/.test(label)) setPerFy('totalIncome', vals, FINANCIAL_FIELD_BOUNDS.totalIncome);
      else if (/profit\s*after\s*tax|^pat\b/.test(label)) setPerFy('profit', vals, FINANCIAL_FIELD_BOUNDS.profit);
      else if (/ebitda/.test(label)) setPerFy('ebitda', vals, FINANCIAL_FIELD_BOUNDS.ebitda);
      else if (/revenue/.test(label)) setPerFy('revenue', vals, FINANCIAL_FIELD_BOUNDS.revenue);
      else if (/net\s*worth/.test(label)) setIf('netWorth', gate(leftmost, FINANCIAL_FIELD_BOUNDS.netWorth));
      else if (/reserves/.test(label)) setIf('reservesAndSurplus', gate(leftmost, FINANCIAL_FIELD_BOUNDS.reservesAndSurplus));
      else if (/total\s*borrow/.test(label)) setIf('totalBorrowing', gate(leftmost, FINANCIAL_FIELD_BOUNDS.totalBorrowing));
      else if (/\bassets\b/.test(label)) setIf('totalAssets', gate(leftmost, FINANCIAL_FIELD_BOUNDS.totalAssets));
    }
  }

  // ---- KPI + valuation tables (under the "Key Performance Indicator" heading) ----
  const kpiIdx = html.search(/Key Performance Indicator/i);
  if (kpiIdx >= 0) {
    const region = html.slice(kpiIdx, kpiIdx + 8000);
    const tables = region.match(/<table[\s\S]*?<\/table>/gi) ?? [];
    const kpiTable = tables.find((t) => /RoNW|RoE\b|Debt\s*\/?\s*Equity/i.test(t) && !/Pre\s*IPO/i.test(t));
    const valTable = tables.find((t) => /Pre\s*IPO/i.test(t));

    if (kpiTable) {
      // The first column is often a part year (Sep 30); only the latest 31 March column is a yearly figure.
      const header = rowCells(kpiTable.match(/<tr[\s\S]*?<\/tr>/i)?.[0] ?? '');
      const full = kpiColumns(header).full;
      for (const tr of full ? tbodyRows(kpiTable) : []) {
        const cells = rowCells(tr);
        if (cells.length < 2) continue;
        const label = cells[0].toLowerCase();
        if (/^roe\b/.test(label)) setIf('roe', gate(parseFinancialNumber(cells[full!.index]), FINANCIAL_FIELD_BOUNDS.roe));
        else if (/ronw/.test(label)) setIf('ronw', gate(parseFinancialNumber(cells[full!.index]), FINANCIAL_FIELD_BOUNDS.ronw));
        else if (/debt\s*\/?\s*equity/.test(label)) setIf('debtToEquity', gate(parseFinancialNumber(cells[full!.index]), FINANCIAL_FIELD_BOUNDS.debtToEquity));
      }
    }

    if (valTable) {
      for (const tr of tbodyRows(valTable)) {
        const cells = rowCells(tr);
        if (cells.length < 2) continue;
        const label = cells[0].toLowerCase();
        if (/\beps\b/.test(label)) {
          setIf('preIpoEps', gate(parseFinancialNumber(cells[1]), FINANCIAL_FIELD_BOUNDS.eps));
          const post = gate(parseFinancialNumber(cells[2]), FINANCIAL_FIELD_BOUNDS.eps);
          setIf('postIpoEps', post);
          setIf('eps', post); // the post-issue EPS is the listed-share EPS
        } else if (/p\s*\/\s*e/.test(label)) {
          setIf('peRatio', gate(parseFinancialNumber(cells[2]), FINANCIAL_FIELD_BOUNDS.peRatio));
        } else if (/promoter\s*holding/.test(label)) {
          setIf('promoterHoldingPreIssue', gate(parseFinancialNumber(cells[1]), FINANCIAL_FIELD_BOUNDS.promoterHolding));
          setIf('promoterHoldingPostIssue', gate(parseFinancialNumber(cells[2]), FINANCIAL_FIELD_BOUNDS.promoterHolding));
        } else if (/market\s*cap/.test(label)) {
          setIf('marketCap', gate(parseFinancialNumber(cells[1]), FINANCIAL_FIELD_BOUNDS.marketCap));
        }
      }
    }
  }

  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Extract the peer-comparison rows from a Chittorgarh detail page. The IPO's own
 * row is included (the page lists it for comparison); the caller filters it out
 * by company name. Returns [] when the page carries no peer table.
 */
export function extractPeersFromDetailHtml(html: string): ExtractedPeer[] {
  if (!html) return [];
  const peerTable = getTableById(unescapeRscHtml(html), 'analysisTable');
  if (!peerTable) return [];

  const headRow = peerTable.match(/<thead[\s\S]*?<\/thead>/i)?.[0] ?? '';
  const heads = rowCells(headRow).map((h) => h.toLowerCase());
  const colIndex = (re: RegExp) => heads.findIndex((h) => re.test(h));
  const iEps = heads.findIndex((h) => /eps/.test(h) && !/dilut/.test(h));
  const iDil = colIndex(/diluted/);
  const iNav = colIndex(/nav/);
  const iPe = colIndex(/p\s*\/\s*e/);
  const iRonw = colIndex(/ronw/);

  const num = (cells: string[], i: number): number | undefined => {
    if (i < 0) return undefined;
    const n = parseFinancialNumber(cells[i]);
    return n == null ? undefined : n;
  };

  const peers: ExtractedPeer[] = [];
  for (const tr of tbodyRows(peerTable)) {
    const cells = rowCells(tr);
    if (cells.length < 2) continue;
    const companyName = cells[0].trim();
    if (companyName.length < 2 || !/[A-Za-z]/.test(companyName)) continue;
    const peer: ExtractedPeer = { companyName };
    const eps = num(cells, iEps);
    const dil = num(cells, iDil);
    const nav = num(cells, iNav);
    const pe = gate(num(cells, iPe) ?? NaN, FINANCIAL_FIELD_BOUNDS.peRatio);
    const ronw = gate(num(cells, iRonw) ?? NaN, FINANCIAL_FIELD_BOUNDS.ronw);
    if (eps != null) peer.eps = eps;
    if (dil != null) peer.dilutedEps = dil;
    if (nav != null) peer.nav = nav;
    if (pe != null) peer.peRatio = pe;
    if (ronw != null) peer.ronw = ronw;
    peers.push(peer);
  }
  return peers;
}

/**
 * Extract the objects-of-issue lines from a Chittorgarh detail page. Returns []
 * when the page carries no objectives table. Amount is null when not yet
 * disclosed (e.g. "[●]") — never guessed.
 */
export function extractObjectivesFromDetailHtml(html: string): ExtractedObjective[] {
  if (!html) return [];
  const objTable = getTableById(html, 'ObjectiveIssue');
  if (!objTable) return [];

  const objectives: ExtractedObjective[] = [];
  for (const tr of tbodyRows(objTable)) {
    const cells = rowCells(tr);
    if (cells.length < 2) continue;
    const sno = parseInt(cells[0].replace(/\D/g, ''), 10);
    const description = cells[1].trim();
    if (!Number.isFinite(sno) || description.length < 3) continue;
    const amount = gate(parseFinancialNumber(cells[2] ?? ''), FINANCIAL_FIELD_BOUNDS.objectiveAmount);
    objectives.push({ sno, description, amount });
  }
  return objectives;
}

/** Plausible company-description length bounds (#69). */
const MIN_DESC = 20;
const MAX_DESC = 5000;

/**
 * Extract the company business description ("About <Company>") from a Chittorgarh
 * detail page (#69 — company_description is 0/285). Chittorgarh renders it as:
 *   <div id="ipoSummary" class="...collapse "><p>Incorporated in 2019, ...</p>...</div>
 *
 * Pure (html -> value), with an output-plausibility gate: returns null when the
 * block is absent or the text is implausibly short/long. HTML tags are stripped
 * and entities decoded so the stored value is clean prose (never markup).
 */
export function extractCompanyDescriptionFromDetailHtml(html: string): string | null {
  if (!html) return null;

  const m = html.match(/<div[^>]*id="ipoSummary"[^>]*>([\s\S]*?)<\/div>/i);
  if (!m) return null;

  const text = m[1]
    .replace(/<\/(p|li|br)\s*>/gi, ' ') // keep word spacing across block tags
    .replace(/<[^>]+>/g, ' ') // strip remaining tags
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;|&rsquo;|&apos;/g, "'")
    .replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length < MIN_DESC || text.length > MAX_DESC) return null; // implausible
  return text;
}

/**
 * Extract the ISIN from a Chittorgarh detail page (#71 historical ingestion).
 * Rendered as: <a href="/glossary/isin/...">ISIN</a></span></td><td ...>INE0LEZ01016</td>.
 * ISIN format: 2 letters + 9 alphanumerics + 1 check digit (12 chars). Returns
 * null when absent/malformed.
 */
export function extractIsinFromDetailHtml(html: string): string | null {
  if (!html) return null;
  const m = html.match(/ISIN<\/a>[\s\S]{0,160}?\b([A-Z]{2}[0-9A-Z]{9}[0-9])\b/i);
  if (!m) return null;
  const isin = m[1].toUpperCase();
  // Indian equity ISIN (INE + 9) with a valid ISO 6166 check digit; anything else is not an ISIN we store.
  return /^INE[A-Z0-9]{9}$/.test(isin) && isinCheckDigitValid(isin) ? isin : null;
}

/** Plausible issue-size bounds in crore (#71): ₹1 Cr .. ₹5,00,000 Cr. */
const MIN_ISSUE_CR = 1;
const MAX_ISSUE_CR = 500000;

/**
 * Extract the total issue size (in RUPEES) from a Chittorgarh detail page
 * (#71). Rendered as: "book build issue </a></span> of ₹2,980.76 cr". Returns
 * rupees (crore × 1e7) to match the issue_size storage convention, or null when
 * absent/implausible.
 */
export function extractIssueSizeRupeesFromDetailHtml(html: string): number | null {
  if (!html) return null;
  const m = html.match(/issue\s*<\/a>\s*<\/span>\s*of\s*₹\s*([0-9,]+(?:\.[0-9]+)?)\s*cr/i)
    ?? html.match(/of\s*₹\s*([0-9,]+(?:\.[0-9]+)?)\s*cr/i);
  if (!m) return null;
  const cr = parseFloat(m[1].replace(/,/g, ''));
  if (!Number.isFinite(cr) || cr < MIN_ISSUE_CR || cr > MAX_ISSUE_CR) return null;
  return Math.round(cr * 10000000); // crore -> rupees
}

/**
 * Extract the basis-of-allotment date from a Chittorgarh detail page (T-278
 * P3-3). Neither NSE, BSE, nor the bulk Chittorgarh JSON reports ever supply
 * this field — Moneycontrol only captures it while an IPO sits in its
 * site-side "Closed" bucket (a window many IPOs are never scraped during),
 * so it stays permanently NULL for most rows. The detail page's "IPO
 * Timeline" block renders it as:
 *   <a title="Tentative Allotment" href="/keyword/tentative-allotment/118/">
 *     Allotment</a></span><span class="text-end">Thu, Dec 26, 2024</span>
 * Returns an ISO 8601 date string (YYYY-MM-DD), or null when absent/unparsable.
 */
const MONTH_ABBR: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

/**
 * Parse one printed timeline date into YYYY-MM-DD through explicit components. Accepts both layouts:
 * "Thu, Dec 26, 2024" (old) and "Mon, 28 Dec 2026" (current). Anything else, or an impossible day, is null.
 */
export function parseTimelineDate(raw: string): string | null {
  const m = raw.trim().match(/^(?:[A-Za-z]{3,9},\s*)?(?:([A-Za-z]{3})[a-z]*\s+(\d{1,2})|(\d{1,2})\s+([A-Za-z]{3})[a-z]*),?\s+(\d{4})$/);
  if (!m) return null;
  const month = MONTH_ABBR[(m[1] ?? m[4]).toLowerCase()];
  if (!month) return null;
  const day = (m[2] ?? m[3]).padStart(2, '0');
  const iso = `${m[5]}-${month}-${day}`;
  const check = new Date(`${iso}T00:00:00Z`);
  if (isNaN(check.getTime()) || check.getUTCDate() !== Number(day)) return null;
  return iso;
}

/**
 * Since 17 Dec 2026 the open and close entries print the day as three spans (day, month year, weekday);
 * that exact shape is joined back into "Wed, 15 Jan 2020" and still checked against the machine date.
 */
const SPLIT_DAY = /^\s*<span class="ipo-tl__day">([^<]*)<\/span><span class="ipo-tl__mon">([^<]*)<\/span><span class="ipo-tl__wd">([^<]*)<\/span>\s*$/;
const joinSplitDay = (body: string) =>
  body.replace(SPLIT_DAY, (_m, day, month, weekday) => `${weekday.trim()}, ${day.trim()} ${month.replace(/\s+/g, ' ').trim()}`);

/**
 * Every printed date of the "IPO Timeline" entry whose keyword link has this title, from BOTH layouts:
 *   old:     <a title="T">..</a></span><span class="text-end">Thu, Dec 26, 2024</span>
 *   current: <a title="T">..</a></span></span><time class="ipo-tl__date" dateTime="2026-12-28">Mon, 28 Dec 2026</time>
 * In the current layout the printed text and the dateTime attribute must agree; if they do not, the
 * entry is returned as an unreadable string so the caller blanks it (uncertain = blank, never a guess).
 */
export function readTimelineDateTexts(html: string, title: string): string[] {
  if (!html) return [];
  const esc = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const out: string[] = [];
  const oldRe = new RegExp(`title="${esc}"[^>]*>[^<]*</a></span><span class="text-end">([^<]*)</span>`, 'gi');
  for (const m of html.matchAll(oldRe)) out.push(m[1]);
  const newRe = new RegExp(`title="${esc}"[^>]*>[^<]*</a></span></span><time([^>]*)>([\\s\\S]*?)</time>`, 'gi');
  for (const m of html.matchAll(newRe)) {
    if (!/class="ipo-tl__date"/.test(m[1])) continue;
    const body = joinSplitDay(m[2].replace(/<!--[\s\S]*?-->/g, ''));
    if (body.includes('<')) {
      logger.warn({ title, markup: m[2].slice(0, 120) }, 'timeline date <time> has nested markup the reader cannot read; date left blank');
      out.push('unreadable or conflicting: nested markup in <time>');
      continue;
    }
    const attr = m[1].match(/dateTime="(\d{4}-\d{2}-\d{2})"/i)?.[1] ?? null;
    const printed = body.trim();
    if (/^(n\/?a|tbd|tba|-+)$/i.test(printed)) { out.push(printed); continue; }
    const iso = parseTimelineDate(printed);
    out.push(iso !== null && attr === iso ? printed : `unreadable or conflicting: "${printed}" vs ${attr}`);
  }
  return out;
}

export function extractAllotmentDateFromDetailHtml(html: string): string | null {
  const raws = [...new Set(readTimelineDateTexts(html, 'Tentative Allotment').map((r) => r.trim()))];
  if (raws.length !== 1) return null; // none, or two different dates printed
  return parseTimelineDate(raws[0]);
}

/**
 * Extract the total issue size (in RUPEES) from a Chittorgarh per-IPO detail
 * page (W-177 repair backfill — `scripts/backfill-issue-size-chittorgarh-
 * detail.ts`). The write-time guard rejects a raw share count landing in the
 * rupees column (e.g. ESDS Software 17,647,058 stored where ~Rs757 Cr belongs)
 * — this extractor sources the REAL rupee figure from the detail page instead
 * of deriving it by arithmetic (shares x cap is wrong for several real IPOs:
 * anchor-portion timing, floor-vs-cap pricing — see the backfill script header).
 *
 * The detail page renders the total as a crore figure, e.g.:
 *   <a title="Issue Size">Issue Size</a></span></td><td><span>₹757.06 Cr</span></td>
 *   <td>Total Issue Size</td><td>Rs 91.50 Crores</td>
 *   1,76,47,058 shares (aggregating up to ₹757.06 Cr)
 *
 * Plausibility gate (never persisted otherwise):
 *   1. the parsed rupee figure must be >= the segment floor
 *      (`MAINBOARD_ISSUE_SIZE_FLOOR` / `SME_ISSUE_SIZE_FLOOR` — the SAME
 *      constants the write-time guard uses, imported, never re-typed);
 *   2. when the page ALSO states a share count in the same phrase
 *      ("<shares> shares (aggregating up to <Cr>)"), `shares * priceRangeMax`
 *      must be within 25% of the parsed rupee figure, else the page's own
 *      numbers disagree and the value is rejected as ambiguous.
 * Returns null when the label is absent, the amount is unparsable, or either
 * gate fails — never a guessed/derived value.
 */
export interface IssueSizeDetailOptions {
  // Caller passes the SAME segment-floor constant the write-time guard uses
  // (`MAINBOARD_ISSUE_SIZE_FLOOR` / `SME_ISSUE_SIZE_FLOOR` from
  // data-consolidation-service.ts) — not re-imported here to avoid a module
  // cycle (that service imports field-priority-matrix.ts, which imports
  // FINANCIAL_FIELD_BOUNDS from THIS file).
  floor: number | null;
  priceRangeMax: number | null;
  // Identity anchor for the prose fallback (round 4): the page's own company
  // name, when known, restricts "of ₹<amount> crore" prose matches to a
  // sentence actually ABOUT this IPO (never a neighbouring IPO's figure).
  companyName?: string | null;
}

const ISSUE_SIZE_CROSS_CHECK_TOLERANCE = 0.25;

function parseCroreToRupees(amountStr: string): number | null {
  const cleaned = amountStr.replace(/,/g, '');
  const amount = parseFloat(cleaned);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return scaleToRupees(amount, RUPEES_PER_CRORE);
}

export function extractIssueSizeFromDetailHtml(
  html: string,
  opts: IssueSizeDetailOptions
): number | null {
  if (!html) return null;

  // The real page (T-issue-size-repair fix round) renders React comment
  // nodes (`<!-- -->`) between every number and its unit — "1,67,83,216<!--
  // --> <!-- -->shares <br/>(agg. up to ₹<!-- -->720<!-- --> <!-- -->Cr)" —
  // strip them BEFORE matching so `\s*` gaps in the patterns below actually
  // land on the digits/words, not on a comment node.
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');

  // Prefer the exact "Total Issue Size" anchor by its title attribute — a
  // "Issue Size (Year-wise)" nav link (real page) sits earlier in the
  // document and must never match: its title/text carry the extra
  // "(Year-wise)" text so neither this nor the fallback patterns match it.
  const labelMatch =
    clean.match(/title="Total Issue Size"[\s\S]{0,200}?<\/a>([\s\S]{0,260})/i) ??
    clean.match(/(?:Total\s+)?Issue\s*Size\s*<\/a>([\s\S]{0,260})/i) ??
    clean.match(/(?:Total\s+)?Issue\s*Size\s*<\/(?:td|span)>([\s\S]{0,260})/i) ??
    clean.match(/(?:Total\s+)?Issue\s*Size[^<]{0,20}<\/[a-z]+>([\s\S]{0,260})/i);

  let rupees: number | null = null;
  let sharesOnPage: number | null = null;

  if (labelMatch) {
    // Round 4 (checker finding): the raw {0,260}-char capture had no row
    // boundary, so an EMPTY "Total Issue Size" cell (shares only, no Cr
    // figure) could fall through to the NEXT `<tr>` and pick up a
    // neighbouring row's crore figure instead of returning null. Truncate
    // the block at the first `</tr>` — the source figure must come from
    // THIS row, never an adjacent one.
    const rawBlock = labelMatch[1];
    const rowEnd = rawBlock.search(/<\/tr>/i);
    const block = rowEnd === -1 ? rawBlock : rawBlock.slice(0, rowEnd);

    // "1,67,83,216 shares (agg. up to ₹720 Cr)" — shares + amount stated
    // together lets us cross-check the page's own numbers. "agg." is the
    // real page's abbreviation; "aggregating" also matches (older/other pages).
    const combined = block.match(
      /([\d,]+)\s*shares[\s\S]{0,100}?(?:aggregating|agg\.?)\s+up\s+to\s*(?:₹|Rs\.?\s*)?([\d,.]+)\s*Cr(?:ore)?s?\b/i
    );

    if (combined) {
      rupees = parseCroreToRupees(combined[2]);
      const shares = parseInt(combined[1].replace(/,/g, ''), 10);
      sharesOnPage = Number.isFinite(shares) ? shares : null;
    } else {
      const plain = block.match(/(?:₹|Rs\.?\s*)([\d,.]+)\s*Cr(?:ore)?s?\b/i);
      if (plain) rupees = parseCroreToRupees(plain[1]);
    }
  } else {
    // Fallback: the page prose ("... fresh issue of 1.68 crore shares of
    // ₹720.00 crore.") — used ONLY when the detail-table row itself is
    // absent. Round 4 (checker finding): the original pattern had no
    // identity anchor and could match a DECOY sentence about a different
    // IPO elsewhere on the page. Require the matching sentence to also
    // name THIS IPO's company (when known) or, failing that, to read as an
    // actual issue-size statement ("IPO" + "fresh issue"/"offer for sale"
    // in the same sentence) — never a bare "of ₹<x> crore" match anywhere
    // in the document.
    const sentences = clean.split(/(?<=[.!?])\s+/);
    for (const sentence of sentences) {
      const m = sentence.match(/of\s*₹\s*([\d,.]+)\s*Cr(?:ore)?s?\b/i);
      if (!m) continue;
      const hasCompany =
        !!opts.companyName && sentence.toLowerCase().includes(opts.companyName.toLowerCase());
      const hasIssueSizeContext =
        /\bIPO\b/i.test(sentence) && (/fresh issue/i.test(sentence) || /offer for sale/i.test(sentence));
      if (hasCompany || hasIssueSizeContext) {
        rupees = parseCroreToRupees(m[1]);
        break;
      }
    }
  }

  if (rupees === null) return null;

  if (opts.floor !== null && rupees < opts.floor) return null;

  if (sharesOnPage !== null && opts.priceRangeMax) {
    const computed = sharesOnPage * opts.priceRangeMax;
    const deviation = Math.abs(rupees - computed) / rupees;
    if (deviation > ISSUE_SIZE_CROSS_CHECK_TOLERANCE) return null;
  }

  return Math.round(rupees);
}

/** Plausible face-value bounds for an Indian equity share (₹1 .. ₹1,000 per share). */
const MIN_FACE_VALUE = 1;
const MAX_FACE_VALUE = 1000;

/**
 * Extract the per-share face value from a Chittorgarh detail page (lane C
 * item 2 slice 6 — the face-value-as-price-band repair). Rendered as:
 *   <a title="Face Value" href="/keyword/face-value/279/">Face Value</a>
 *   </span></td><td class="text-end"><span class="text-end">₹<!-- -->10
 *   <!-- --> per share</span></td>
 * (measured live: stanbik-agro-ipo/2602, 2026-09-16). HTML comments
 * (`<!-- -->`) sit between the rupee sign and the digits and between the
 * digits and " per share" — the pattern tolerates arbitrary markup there
 * rather than assuming plain text. Returns null when absent or outside the
 * plausible range, mirroring every other extractor in this file.
 */
export function extractFaceValueFromDetailHtml(html: string): number | null {
  const value = extractFaceValueDecimalFromDetailHtml(html);
  return value === null ? null : Math.round(value);
}

/** The printed face value with its decimals kept (Rs 2.50 stays 2.5); the field-walk fetcher uses this. */
export function extractFaceValueDecimalFromDetailHtml(html: string): number | null {
  if (!html) return null;
  const m = html.match(/Face\s*Value\s*<\/a>[\s\S]{0,200}?₹[\s\S]{0,40}?([\d,]+(?:\.\d+)?)[\s\S]{0,40}?per\s*share/i);
  if (!m) return null;
  const value = parseFloat(m[1].replace(/,/g, ''));
  if (!Number.isFinite(value)) return null;
  if (value < MIN_FACE_VALUE || value > MAX_FACE_VALUE) return null;
  return value;
}
