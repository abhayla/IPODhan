// EPS after the issue, P/E and price to book are worked out when a page is read (OD-284, OD-297), so no stored-value
// check sees a wrong one. This recomputes them from the stored filing figures, on its own arithmetic (not the
// page's function), and compares with what the page prints. Part of the daily gap check. Read-only.

const RUPEES_PER_UNIT = { LAKH: 100_000, MILLION: 1_000_000, CRORE: 10_000_000 };

const TILES = [
  { key: 'pe', title: 'Price-to-Earnings (P/E)', label: 'P/E', tolerance: 0.01, of: (f) => ratio(f.cap, f.row.epsDiluted) },
  { key: 'epsAfter', title: 'EPS after the issue', label: 'EPS after the issue', of: (f) => ratio(rupees(f.row), f.shares) },
  { key: 'peAfter', title: 'P/E after the issue', label: 'P/E after the issue', of: (f) => ratio(f.cap * f.shares, rupees(f.row)) },
  { key: 'pb', title: 'Price to book', label: 'price to book', of: (f) => ratio(f.cap, f.row.nav) },
];

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const ratio = (top, bottom) => (num(top) > 0 && num(bottom) > 0 ? num(top) / num(bottom) : null);
function rupees(row) {
  const unit = RUPEES_PER_UNIT[String(row.unit ?? '').toUpperCase()];
  return unit && num(row.pat) !== null ? num(row.pat) * unit : null;
}

/** `{ pe?: { year, value } }` for the tiles the page shows; a range is read at its upper (cap price) end. */
export function readTiles(html) {
  const out = {};
  for (const m of String(html).matchAll(/aria-label="Info about ([^"]*)"[\s\S]*?<div class="text-2xl font-bold[^"]*">([\s\S]*?)<\/div>/g)) {
    const [, title, shown] = m;
    const tile = TILES.find((t) => title === t.title || title.startsWith(`${t.title},`));
    const figures = shown.replace(/<[^>]*>/g, ' ').replace(/,/g, '').match(/-?\d+(\.\d+)?/g);
    if (!tile || !figures) continue;
    const year = title.match(/, FY(\d{4})/);
    out[tile.key] = { year: year ? Number(year[1]) : null, value: Number(figures.at(-1)) };
  }
  return out;
}

/** The latest full April to March year, its restated row first. */
function latestFullYear(rows, today) {
  const full = rows.filter((r) => (!r.periodEnd || String(r.periodEnd).endsWith('-03-31')) && `${r.fiscalYear}-03-31` < today);
  const year = Math.max(...full.map((r) => r.fiscalYear));
  const same = full.filter((r) => r.fiscalYear === year);
  return same.find((r) => r.basis === 'RESTATED') ?? same[0];
}

/** `page`: the public detail answer of one IPO. A blank tile is never a mismatch: a guard may have refused it. */
export function checkValuationTiles(page, html, today) {
  const row = latestFullYear(page.valuationFigures ?? [], today);
  const facts = row && { row, cap: num(page.ipo.priceRangeMax), shares: num(page.ipoDetails?.sharesPostIssue) };
  const out = { checked: 0, mismatches: [] };
  const tiles = readTiles(html);
  for (const t of TILES) {
    const shown = tiles[t.key];
    if (!shown) continue;
    out.checked += 1;
    const name = `${page.ipo.slug} ${t.label}`;
    const want = facts ? t.of(facts) : null;
    if (row && shown.year !== null && shown.year !== row.fiscalYear) {
      out.mismatches.push(`${name}: page names FY${shown.year}, the latest full year stored is FY${row.fiscalYear}`);
    } else if (want === null) {
      out.mismatches.push(`${name} FY${shown.year}: page ${shown.value.toFixed(2)}, no stored figure supports it`);
    } else if (Math.abs(shown.value - want) > Math.max(0.01, want * (t.tolerance ?? 0.005))) {
      out.mismatches.push(`${name} FY${row.fiscalYear}: page ${shown.value.toFixed(2)}, figures give ${want.toFixed(2)}`);
    }
  }
  return out;
}

export function valuationLine({ checked, ipos, mismatches, failed, without, problem }) {
  // An unread page could hide a wrong tile, so more than one in ten failing is not a measurement.
  const why = problem
    ?? (without ? `the API gave no statement figures for ${without} of ${ipos} IPOs`
      : failed * 10 > ipos ? `${failed} of ${ipos} pages could not be read` : null);
  if (why) return `valuation tiles: NOT CHECKED (${why})`;
  if (mismatches.length) return `valuation tiles: ${mismatches.length} of ${checked} differ from the stored figures`;
  return `valuation tiles: ${checked} agree on ${ipos} live IPOs`;
}

/** `pages`: detail answers. `html(slug)`: the reader's page. `today`: YYYY-MM-DD in IST. */
export async function measureValuationTiles(pages, html, today) {
  const out = { checked: 0, ipos: pages.length, mismatches: [], failed: 0, without: 0 };
  for (const page of pages) {
    if (!Array.isArray(page.valuationFigures)) {
      out.without += 1;
      continue;
    }
    try {
      const one = checkValuationTiles(page, await html(page.ipo.slug), today);
      out.checked += one.checked;
      out.mismatches.push(...one.mismatches);
    } catch {
      out.failed += 1;
    }
  }
  return out;
}
