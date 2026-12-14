// A38: recently listed IPOs must carry a listing price on the public history list.
//
// Found 2026-12-14: the listing-price source answered zero rows from about 22 Sep 2026
// (its report address changed), the scraper logged one error line per cycle that nobody
// read, and 95 of the newest 100 history rows on production showed no issue price, no
// listing price and no listing gain. This reads the PUBLIC list, so it runs from anywhere
// after every deploy (audit-prod.mjs) and fails with the slugs, not a bare count.
//
// Pure: history rows in, a verdict out.

/** A listing price normally arrives the evening of listing day; allow a few days of slack. */
export const LISTING_PRICE_GRACE_DAYS = 4;
/** Look back this far. Older rows are the reference comparison's job. */
export const LISTING_PRICE_WINDOW_DAYS = 120;
/** Some rows never match the source (renamed, withdrawn after listing date). Tolerate a few. */
export const LISTING_PRICE_MAX_BLANK_SHARE = 0.1;
/** Below this many rows in the window the share is noise; the check passes with a note. */
export const LISTING_PRICE_MIN_SAMPLE = 5;

/**
 * @param {Array<{slug?: string, listingDate?: string|null, listingClose?: number|string|null}>} rows
 * @param {Date} now
 */
export function listingPriceWindow(rows, now) {
  const dayMs = 86_400_000;
  const inWindow = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const day = typeof r?.listingDate === 'string' ? r.listingDate.slice(0, 10) : null;
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const age = (now.getTime() - Date.parse(`${day}T00:00:00Z`)) / dayMs;
    if (age < LISTING_PRICE_GRACE_DAYS || age > LISTING_PRICE_WINDOW_DAYS) continue;
    inWindow.push(r);
  }
  return { inWindow, blank: inWindow.filter((r) => !(Number(r.listingClose) > 0)) };
}

/**
 * B22: the blank rows by identity, for the 400-day comparison (report 82 carries no listing price,
 * so this is a site-side invariant, named per slug so a baseline diff reads NEW / GONE).
 */
export function listingPriceBlankRows(rows, now) {
  return listingPriceWindow(rows, now).blank.map((r) => ({
    check: 'listed_without_listing_price',
    slug: r.slug || '(no slug)',
    detail: `listing date ${String(r.listingDate).slice(0, 10)}, no listing price`,
  }));
}

export function listingPriceCoverage(rows, now) {
  const { inWindow, blank } = listingPriceWindow(rows, now);
  const share = inWindow.length === 0 ? 0 : blank.length / inWindow.length;
  const enough = inWindow.length >= LISTING_PRICE_MIN_SAMPLE;
  const pass = !enough || share <= LISTING_PRICE_MAX_BLANK_SHARE;
  const names = blank.slice(0, 10).map((r) => r.slug || '(no slug)').join(', ');
  const detail = !enough
    ? `only ${inWindow.length} IPO(s) listed ${LISTING_PRICE_GRACE_DAYS}-${LISTING_PRICE_WINDOW_DAYS} days ago - too few to judge`
    : `${blank.length} of ${inWindow.length} IPOs listed ${LISTING_PRICE_GRACE_DAYS}-${LISTING_PRICE_WINDOW_DAYS} days ago have no listing price` +
      (blank.length ? `: ${names}${blank.length > 10 ? ` and ${blank.length - 10} more` : ''}` : '');
  return { pass, total: inWindow.length, blank: blank.length, share, detail };
}

/** Pages of 100 CLOSED rows the audit reads before it says the list was cut. */
export const CLOSED_LIST_MAX_PAGES = 5;

/**
 * The history list holds LISTED rows only. A CLOSED row carries no listing price by definition,
 * so it joins the sample as a blank. A slug already in the history list is not added again
 * (a row can change status between the two reads).
 * @param {Array<{slug?: string}>} historyRows
 * @param {Array<{slug?: string, listingDate?: string|null}>} closedRows
 */
export function withStrandedClosedRows(historyRows, closedRows) {
  const out = Array.isArray(historyRows) ? [...historyRows] : [];
  const seen = new Set(out.map((r) => r?.slug).filter(Boolean));
  for (const r of Array.isArray(closedRows) ? closedRows : []) {
    if (!r?.slug || seen.has(r.slug)) continue;
    seen.add(r.slug);
    out.push({ slug: r.slug, listingDate: r.listingDate ?? null, listingClose: null });
  }
  return out;
}
