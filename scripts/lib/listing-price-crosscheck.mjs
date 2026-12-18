// P8 / E-listing-price-crosscheck: names every SCRAPER-written listing price that differs from
// Chittorgarh report 25 ("Close Price on Listing") by more than the tolerance. The 400-day
// comparison does not carry listing price, so nothing else reads this field against a reference.
// Pure functions only; the nightly floor script does the DB read and the fetch.
import { normalizeCompanyKey } from './detection-floor-checks.mjs';

export const LISTING_PRICE_TOLERANCE = 0.01;
const API_BASE = 'https://webnodejs.chittorgarh.com/cloud/report/data-read';
const NAME_DATE_WINDOW_DAYS = 3;

export function listingReportWindows(todayIst) {
  const y = Number(String(todayIst).slice(0, 4));
  const fy = (a) => `${a}-${String((a + 1) % 100).padStart(2, '0')}`;
  const out = [];
  for (const year of [y, y - 1]) {
    for (const range of [fy(year - 1), fy(year)]) for (const cat of ['mainboard', 'sme']) out.push({ cat, year, range });
  }
  return out;
}

// The last path part must be `all` (A38: `0` answers 200 with no rows).
export function listingReportUrl({ cat, year, range }, perPage = 10, page = 1) {
  return `${API_BASE}/25/${page}/${perPage}/${year}/${range}/0/${cat}/all?search=&v=15-11`;
}

const num = (v) => {
  if (v == null) return null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) && String(v).trim() !== '' ? n : null;
};

export function parseReport25Rows(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const listingClose = num(r?.['Close Price on Listing (Rs.)']);
    if (listingClose == null || listingClose <= 0) continue;
    out.push({
      name: String(r['Company'] ?? '').replace(/<[^>]+>/g, '').trim(),
      isin: String(r['~isin'] ?? r['ISIN'] ?? '').trim().toUpperCase() || null,
      listingDate: parseDay(r['Listing Date']),
      listingClose,
    });
  }
  return out;
}

function parseDay(v) {
  if (!v) return null;
  const t = Date.parse(`${String(v).trim()} UTC`);
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
}

const dayGap = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

function matchReportRow(db, reportRows) {
  const isin = db.isin ? String(db.isin).trim().toUpperCase() : null;
  if (isin) {
    const hit = reportRows.find((r) => r.isin === isin);
    if (hit) return hit;
  }
  const key = normalizeCompanyKey(db.name);
  if (!key || !db.listingDate) return null;
  return reportRows.find((r) => r.listingDate && normalizeCompanyKey(r.name) === key && dayGap(r.listingDate, db.listingDate) <= NAME_DATE_WINDOW_DAYS) ?? null;
}

/**
 * @param dbRows {id, slug, name, isin, listingDate 'YYYY-MM-DD', listingPrice, dataSource}
 * @returns {{offenders: Array, compared: number, unmatched: number}}
 */
export function findListingPriceDisagreements(dbRows, reportRows, tolerance = LISTING_PRICE_TOLERANCE) {
  const offenders = [];
  let compared = 0;
  let unmatched = 0;
  for (const d of dbRows) {
    if (d.dataSource !== 'SCRAPER') continue;
    const hit = matchReportRow(d, reportRows);
    if (!hit) { unmatched++; continue; }
    compared++;
    const ours = Number(d.listingPrice);
    if (Math.abs(ours - hit.listingClose) > tolerance) {
      offenders.push({
        id: d.id, slug: d.slug, name: d.name, stored: ours, report: hit.listingClose,
        detail: `"${d.name}" (${d.slug}) stores listing price ${ours} but Chittorgarh report 25 says ${hit.listingClose}`,
      });
    }
  }
  return { offenders, compared, unmatched };
}
