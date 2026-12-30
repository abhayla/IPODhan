// Pure comparison logic for scripts/audit-reference-diff.mjs: one Chittorgarh
// report-82 row against one IPODhan API row. No I/O here so the node:test suite
// can run it on captured fixtures.

const CRORE = 1e7;

export function stripTags(html) {
  return String(html ?? '').replace(/<[^>]+>/g, '').trim();
}

/** Company-name key that survives "IPO", "Ltd.", "Limited" and punctuation differences. */
export function nameKey(name) {
  return stripTags(name)
    .toLowerCase()
    .replace(/&amp;/g, '&')
    .replace(/\bipo\b/g, ' ')
    .replace(/\b(limited|ltd|pvt|private)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function num(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/,/g, '').trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Report 82 prints a clock-made placeholder in `~Issue_Open_Date` when the displayed date cell is blank (an IPO whose
 * dates are not announced: Transline Technologies, 16 Dec 2026, 2027-03-26T12:42:50Z, moving on every read). Real dates
 * are midnight. Same rule as scraper/src/scrapers/chittorgarh-scraper.ts isPlaceholderIsoDate; the audit may not import
 * the scraper; both are tested on the same real Transline row (scraper parse-chittorgarh-date.test.ts, scripts/tests/reference-diff.test.mjs).
 */
export function statedIsoDate(display, iso) {
  const m = /T(\d{2}:\d{2}:\d{2})/.exec(String(iso ?? ''));
  if (String(display ?? '').trim() === '' && m && m[1] !== '00:00:00') return null;
  return isoDate(iso);
}

function isoDate(v) {
  if (!v) return null;
  const m = String(v).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

// D223: the comparison covers open, upcoming and closed-within-7-days IPOs only. This is the one home of the window.
export const CLOSED_WITHIN_DAYS = 7;

const IST_OFFSET_MS = 330 * 60_000;

/** The earliest last-bid day (an IST date) that is still inside the window. */
export function windowStart(now) {
  return new Date(now.getTime() + IST_OFFSET_MS - CLOSED_WITHIN_DAYS * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Whether a reference row, site row or stored result is inside the window. A site row the site itself shows as
 * open or upcoming is inside whatever its dates say; a row with no date at all is not.
 */
export function isCurrentIpo(row, since) {
  if (row?.status === 'OPEN' || row?.status === 'UPCOMING') return true;
  const lastBid = isoDate(row?.closeDate) ?? isoDate(row?.openDate) ?? isoDate(row?.listingDate);
  return lastBid !== null && lastBid >= since;
}

/** Keep the invariants of in-window site rows; a shared reference page counts when either row is inside. */
export function currentInvariants(invariants, slugs) {
  return invariants.filter((v) => slugs.has(v.slug) || (v.check === 'duplicate_reference_page' && slugs.has(/ as (\S+)$/.exec(String(v.detail ?? ''))?.[1])));
}

/** "184.00 to 194.00" -> [184, 194]; "95.00" -> [95, 95]; "" -> [null, null]. */
export function parsePrice(text) {
  const parts = String(text ?? '')
    .split(/\s+to\s+/i)
    .map(num)
    .filter((n) => n !== null);
  if (parts.length === 0) return [null, null];
  return [parts[0], parts[parts.length - 1]];
}

export function listingDateStated(row) {
  const cell = String(row['Listing Date'] ?? '');
  return stripTags(cell) !== '' && !/<span[^>]*>\s*T\s*<\/span>/i.test(cell);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * The listing date the list SHOWS; the hidden `~ListingDate` disagrees on some rows (F-253).
 * Plain-Node twin of scraper/src/utils/report82-listing-date.ts, held equal by report82-listing-date-parity.test.ts.
 */
export function report82ListingDate(row) {
  const shown = /^\s*(\d{1,2})-([A-Za-z]{3})-(\d{4})/.exec(String(row['Listing Date'] ?? ''));
  const month = shown ? MONTHS.indexOf(shown[2].toLowerCase()) + 1 : 0;
  if (shown && month > 0) return `${shown[3]}-${String(month).padStart(2, '0')}-${shown[1].padStart(2, '0')}`;
  const hidden = String(row['~ListingDate'] ?? '');
  const time = /T(\d{2}:\d{2}:\d{2})/.exec(hidden);
  if (String(row['Listing Date'] ?? '').trim() === '' && time && time[1] !== '00:00:00') return null;
  return isoDate(hidden);
}

/** OD-235: an ISIN in its one shape, else null (a malformed value never identifies an issue). */
export function normalizeIsin(raw) {
  const v = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return /^IN[A-Z0-9]{10}$/.test(v) ? v : null;
}

const DAY_MS = 86400000;
const withinOneDay = (a, b) => {
  const x = Date.parse(`${a}T00:00:00Z`);
  const y = Date.parse(`${b}T00:00:00Z`);
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= DAY_MS;
};

export function parseReport82Row(row) {
  const href = String(row.Company ?? '').match(/\/ipo\/([^/]+)\/(\d+)\//);
  const [priceMin, priceMax] = parsePrice(row['Issue Price (Rs.)']);
  const pricing = String(row['Pricing Method'] ?? '').toLowerCase();
  return {
    refSlug: row['~URLRewrite_Folder_Name'] ?? (href ? href[1] : null),
    refId: href ? href[2] : null,
    name: stripTags(row['~IPO'] ?? row.Company),
    segment: /sme/i.test(row['Issue Category'] ?? '') ? 'SME' : 'MAINBOARD',
    issueType: pricing.includes('fixed') ? 'FIXED_PRICE' : pricing.includes('book') ? 'BOOK_BUILDING' : null,
    openDate: statedIsoDate(row['Opening Date'], row['~Issue_Open_Date']),
    closeDate: statedIsoDate(row['Closing Date'], row['~IssueCloseDate']),
    // `~ListingDate` is filled with a tentative date while the displayed cell is blank
    // or carries the "T" badge; only a displayed, unbadged date is a stated one, and it is the one read.
    listingDate: listingDateStated(row) ? report82ListingDate(row) : null,
    compareName: stripTags(row['~compare_name'] ?? ''),
    isin: normalizeIsin(row['~isin']),
    priceMin,
    priceMax,
    issueSizeCr: num(row['Total Issue Amount (Incl.Firm reservations) (Rs.cr.)']),
    // Report 82's fresh/OFS columns exclude firm reservations (the SME market-maker
    // portion); "Total Issue Amount" includes them. The gap is kept so a site value
    // read from the offer document (gross) is not reported as a difference.
    firmReservationCr: (() => {
      const total = num(row['Total Issue Amount (Incl.Firm reservations) (Rs.cr.)']);
      const net = num(row['Issue Amount (Rs.cr.)']);
      return total !== null && net !== null && total > net ? total - net : 0;
    })(),
    freshIssueCr: num(row['Fresh Capital (Rs.cr.)']),
    ofsIssueCr: num(row['Offer for sale (Rs.cr.)']),
  };
}

/** Index site rows by the Chittorgarh slug in verifierUrl, and by name key (first row wins in both). */
export function indexSiteRows(siteRows) {
  const bySlug = new Map();
  const byName = new Map();
  const byIsin = new Map();
  for (const r of siteRows) {
    const m = String(r.verifierUrl ?? '').match(/chittorgarh\.com\/ipo\/([^/]+)\//);
    const entry = { row: r, refSlug: m ? m[1] : null };
    if (m && !bySlug.has(m[1])) bySlug.set(m[1], entry);
    const k = nameKey(r.companyName);
    if (k && !byName.has(k)) byName.set(k, entry);
    const isin = normalizeIsin(r.isin);
    if (isin && !byIsin.has(isin)) byIsin.set(isin, entry);
  }
  return { bySlug, byName, byIsin };
}

/**
 * Slug match first. The name fallback is refused when the site row is bound to a
 * DIFFERENT Chittorgarh issue (same company, earlier or re-filed offer).
 */
export function matchSiteRow(ref, index) {
  const bySlug = index.bySlug.get(ref.refSlug);
  if (bySlug) return bySlug.row;
  for (const key of [nameKey(ref.name), nameKey(ref.compareName ?? '')]) {
    const hit = key ? index.byName.get(key) : null;
    if (hit && (hit.refSlug === null || hit.refSlug === ref.refSlug)) return hit.row;
  }
  // OD-235: the same ISIN and an open date within a day is the same issue even when the names differ
  // (a re-listed company keeps its ISIN, so the date keeps the second offering apart).
  const byIsin = ref.isin ? index.byIsin?.get(ref.isin) : null;
  if (byIsin && (byIsin.refSlug === null || byIsin.refSlug === ref.refSlug) && ref.openDate && byIsin.row.openDate && withinOneDay(ref.openDate, String(byIsin.row.openDate).slice(0, 10))) return byIsin.row;
  return null;
}

const PAGE_MATCH_MAX_DAYS = 180;
const compact = (s) => String(s ?? '').replace(/[^a-z0-9]+/g, '');
const nameKeys = (name) => compact(nameKey(name ?? ''));
const slugCore = (slug) => compact(String(slug ?? '').toLowerCase().replace(/-(ipo|ltd|limited)$/g, ''));
const dayGap = (a, b) => (a && b ? Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS : null);

export const referencePageUrl = (ref) => (ref.refSlug && ref.refId ? `https://www.chittorgarh.com/ipo/${ref.refSlug}/${ref.refId}/` : null);

/**
 * The public API does not publish the page link a row was built from (PR 2067), so each site row's page is taken from
 * the reference row of the same issue. Matched by name or slug with the spaces removed ("Eco Fuel" / "Ecofuel"), or by
 * ISIN and open date. Every site row is matched on its own, so two rows of one issue get the same page and are reported.
 */
export function attachReferencePages(siteRows, refs) {
  const byKey = new Map();
  const byIsin = new Map();
  const put = (map, key, ref) => { if (key) map.set(key, [...(map.get(key) ?? []), ref]); };
  for (const ref of refs) {
    if (!referencePageUrl(ref)) continue;
    for (const key of new Set([nameKeys(ref.name), nameKeys(ref.compareName), slugCore(ref.refSlug)])) put(byKey, key, ref);
    put(byIsin, ref.isin, ref);
  }
  return siteRows.map((row) => {
    if (row.verifierUrl) return row;
    const open = isoDate(row.openDate);
    const named = [...(byKey.get(nameKeys(row.companyName)) ?? []), ...(byKey.get(slugCore(row.slug)) ?? [])]
      .filter((ref) => (dayGap(ref.openDate, open) ?? 0) <= PAGE_MATCH_MAX_DAYS);
    const sameIsin = (byIsin.get(normalizeIsin(row.isin)) ?? []).filter((ref) => (dayGap(ref.openDate, open) ?? Infinity) <= 1);
    const candidates = named.length > 0 ? named : sameIsin;
    const best = candidates.sort((a, b) => (dayGap(a.openDate, open) ?? 0) - (dayGap(b.openDate, open) ?? 0))[0];
    return best ? { ...row, verifierUrl: referencePageUrl(best) } : row;
  });
}

const KPI_JUDGED_FLOOR = 0.8;
// The D223 window holds a handful of closed pages, some with no KPI table: a share is noise there, so a small
// sample fails only when nothing at all was judged. Unread pages fail by name whatever the sample.
const KPI_FLOOR_MIN_SAMPLE = 20;

/** A KPI check that judged almost nothing proves nothing: it must fail, not pass silently. */
export function kpiCoverageShortfall({ total, judged }) {
  if (total === 0 || judged >= total * KPI_JUDGED_FLOOR) return null;
  if (total < KPI_FLOOR_MIN_SAMPLE && (judged > 0 || total < 3)) return null;
  return `KPI check judged ${judged} of ${total} CLOSED/LISTED pages, under ${KPI_JUDGED_FLOOR * 100}%`;
}

function verdict(refValue, siteValue, same) {
  if (refValue === null || refValue === undefined) return 'blank_on_reference';
  if (siteValue === null || siteValue === undefined) return 'blank_on_site';
  return same(refValue, siteValue) ? 'match' : 'differ';
}

const sameText = (a, b) => String(a) === String(b);
// 0.5% or 0.05 Cr, whichever is larger: report 82 rounds to two decimals.
const sameCrore = (a, b) => Math.abs(a - b) <= Math.max(0.05, Math.abs(a) * 0.005);
const sameRupee = (a, b) => Math.abs(a - b) < 0.005;

function rupeesToCrore(v) {
  const n = num(v);
  return n === null ? null : n / CRORE;
}

/**
 * Compare one reference row with the site's list row (and detail payload, when read).
 * Returns one entry per field: { field, reference, site, verdict }.
 */
export function compareRow(ref, site, details, issuePrice = null) {
  const out = [];
  const add = (field, r, s, same) => out.push({ field, reference: r, site: s, verdict: verdict(r, s, same) });
  add('segment', ref.segment, site.segment, sameText);
  add('openDate', ref.openDate, isoDate(site.openDate), sameText);
  add('closeDate', ref.closeDate, isoDate(site.closeDate), sameText);
  // Chittorgarh's listing date is tentative until the IPO lists; only a stated date is compared.
  add('listingDate', ref.listingDate, isoDate(site.listingDate), sameText);
  // Report 82 prints one figure (the issue price, the band's top) once a book-built issue
  // is priced, so the band's floor is comparable only when the reference states a band
  // or the issue is fixed-price.
  const refStatesFloor = ref.priceMin !== ref.priceMax || ref.issueType === 'FIXED_PRICE';
  add('priceMin', refStatesFloor ? ref.priceMin : null, num(site.priceRangeMin), sameRupee);
  // A single printed price is the final issue price, not the band cap: once the site stores
  // its own issue price (listing performance) that is the figure the reference describes.
  const siteIssuePrice = num(issuePrice);
  const refSingle = !refStatesFloor && ref.priceMax !== null && siteIssuePrice !== null && siteIssuePrice > 0;
  add('priceMax', ref.priceMax, refSingle ? siteIssuePrice : num(site.priceRangeMax), sameRupee);
  add('issueSizeCr', ref.issueSizeCr, rupeesToCrore(site.issueSize), sameCrore);
  if (details !== undefined) {
    add('issueType', ref.issueType, details?.issueType ?? null, sameText);
    // The document's gross leg may carry any part of the firm reservation.
    const tol = (a) => Math.max(0.05, Math.abs(a) * 0.005);
    const sameLeg = (a, b) => b >= a - tol(a) && b <= a + ref.firmReservationCr + tol(a);
    // With a reserved part and both legs, the list's legs are not the whole figures and the site
    // stores none (OD-267): nothing to compare a blank against.
    const unstated = ref.firmReservationCr > 0 && ref.freshIssueCr > 0 && ref.ofsIssueCr > 0;
    const leg = (field, r, siteRaw) => {
      const s = rupeesToCrore(siteRaw);
      if (unstated && s === null) return out.push({ field, reference: r, site: s, verdict: 'blank_on_reference' });
      // A reference of zero against nothing stored is the same statement: no such leg.
      if (r === 0 && s === null) out.push({ field, reference: r, site: s, verdict: 'match' });
      else add(field, r, s, sameLeg);
    };
    leg('freshIssueCr', ref.freshIssueCr, details?.freshIssue);
    leg('ofsIssueCr', ref.ofsIssueCr, details?.ofsIssue);
  }
  // An impossible pair is wrong whatever the reference says (class of the Svatantra defect).
  const o = isoDate(site.openDate);
  const c = isoDate(site.closeDate);
  if (o && c && o > c) out.push({ field: 'openAfterClose', reference: null, site: `${o} > ${c}`, verdict: 'differ' });
  return out;
}

/**
 * Standing SME split reading (E-sme-net-split-check), beside the field verdicts and never one of them.
 * PR 2077's rule: report 82 prints each SME leg without the market maker (reserved) part. A single leg IS
 * the whole figure, so a stored value equal to the list's figure is net; with two legs the list states
 * neither full figure. A stored pair equal to both list figures is net too. A reserved part inside the
 * comparison's rounding cannot be told apart and is not judged.
 */
export function smeSplit(ref, details) {
  const reserved = ref.firmReservationCr ?? 0;
  if (ref.segment !== 'SME' || details === undefined || !(reserved > 0)) return null;
  const stored = { freshIssueCr: rupeesToCrore(details?.freshIssue), ofsIssueCr: rupeesToCrore(details?.ofsIssue) };
  const stated = ['freshIssueCr', 'ofsIssueCr'].filter((f) => ref[f] > 0);
  if (stated.length === 0) return null;
  const isNet = (f) => stored[f] !== null && sameCrore(ref[f], stored[f]) && !sameCrore(ref[f] + reserved, stored[f]);
  const twoLeg = stated.length === 2;
  const storedNet = twoLeg && !stated.every(isNet) ? [] : stated.filter(isNet);
  const blankTwoLeg = twoLeg && stated.some((f) => stored[f] === null);
  return storedNet.length || blankTwoLeg ? { storedNet, blankTwoLeg } : null;
}

/** The SME split counts of one run, by identity. Kept out of `results[].fields`, so never a failing item. */
export function summarizeSmeSplit(results) {
  const id = (r) => r.refSlug ?? r.name;
  return {
    storedNet: results.flatMap((r) => (r.smeSplit?.storedNet ?? []).map((f) => `${f} | ${id(r)}`)).sort(),
    blankTwoLeg: results.filter((r) => r.smeSplit?.blankTwoLeg).map(id).sort(),
  };
}

/**
 * Net legs stored since the accepted run. A baseline written before this count existed holds no list and
 * makes nothing NEW: an unchanged value is not a regression. Blank two-leg splits are counted only.
 */
export function newStoredNetLegs(current, baseline) {
  const before = baseline?.smeSplit?.storedNet;
  if (!Array.isArray(before)) return [];
  return (current?.smeSplit?.storedNet ?? []).filter((k) => !before.includes(k));
}

/** Invariants over EVERY site row, matched to the reference or not. */
export function siteInvariants(siteRows) {
  const out = [];
  const seen = new Map();
  for (const r of siteRows) {
    const o = isoDate(r.openDate);
    const c = isoDate(r.closeDate);
    const l = isoDate(r.listingDate);
    if (o && c && o > c) out.push({ check: 'open_after_close', slug: r.slug, detail: `${o} > ${c}` });
    if (l && c && l <= c) out.push({ check: 'listing_not_after_close', slug: r.slug, detail: `listing ${l}, close ${c}` });
    if (r.status === 'LISTED' && !l) out.push({ check: 'listed_without_listing_date', slug: r.slug, detail: 'status LISTED' });
    const m = String(r.verifierUrl ?? '').match(/chittorgarh\.com\/ipo\/[^/]+\/(\d+)\//);
    // OD-203: a closed or listed row that carries its Chittorgarh page must carry its bidding window; the daily job fills a blank.
    if (m && (r.status === 'CLOSED' || r.status === 'LISTED') && (!o || !c)) {
      out.push({ check: 'date_blank_with_page', slug: r.slug, detail: `status ${r.status}, open ${o ?? 'blank'}, close ${c ?? 'blank'}, page ${m[1]}` });
    }
    if (m) {
      if (seen.has(m[1])) out.push({ check: 'duplicate_reference_page', slug: r.slug, detail: `same Chittorgarh page ${m[1]} as ${seen.get(m[1])}` });
      else seen.set(m[1], r.slug);
    }
  }
  return out;
}

/**
 * A17: the reference (report 82) has no registrar column, so a blank registrar is judged on the site alone.
 * A registrar is named in the offer document, so an IPO that has opened (OPEN, CLOSED, LISTED) must carry one;
 * UPCOMING rows may not have it yet. Input rows: { slug, status, registrar } from the per-IPO detail read.
 */
export function registrarBlankRows(reads) {
  return (reads ?? [])
    .filter((r) => r && r.slug && r.status !== 'UPCOMING' && String(r.registrar ?? '').trim() === '')
    .map((r) => ({ check: 'registrar_blank', slug: r.slug, detail: `status ${r.status}, no registrar` }));
}

/**
 * OD-201 (A17): a CLOSED or LISTED IPO with no lot size is a site-side invariant by slug (report 82 carries no lot).
 * Input rows: { slug, status, lotSize } from the per-IPO detail read already made.
 */
export function lotBlankRows(reads) {
  return (reads ?? [])
    .filter((r) => r && r.slug && (r.status === 'CLOSED' || r.status === 'LISTED') && !(Number(r.lotSize) > 0))
    .map((r) => ({ check: 'lot_blank', slug: r.slug, detail: `status ${r.status}, no lot size` }));
}

/**
 * OD-243: an IPO that has opened (OPEN, CLOSED, LISTED) with no face value is a site-side invariant by slug (report 82
 * carries no face value). Every Chittorgarh detail page prints one, and the daily fill writes it behind the flag, so a
 * blank here is a missed fill or a page the fill could not read. UPCOMING rows are not judged (a page may not exist yet).
 * Input rows: { slug, status, faceValue } from the per-IPO detail read already made.
 */
export function faceValueBlankRows(reads) {
  return (reads ?? [])
    .filter((r) => r && r.slug && r.status !== 'UPCOMING' && !(Number(r.faceValue) > 0))
    .map((r) => ({ check: 'face_value_blank', slug: r.slug, detail: `status ${r.status}, no face value` }));
}

/**
 * E-fl-lot-3: a CLOSED or LISTED IPO whose lot x cap breaks the SEBI retail window of its segment
 * (MAINBOARD 10,000 to 15,000; SME at least 100,000, no upper bound; same numbers as SEBI_RETAIL_WINDOW in
 * packages/shared/src/utils/ipo-field-checks.ts). Report 82 carries no lot, so the comparison cannot see a
 * wrong lot; this reads the stored pair. A row with no segment, lot or cap is not judged (lot_blank names a blank lot).
 * Input rows: { slug, status, segment, lotSize, priceRangeMax } from the per-IPO detail read already made.
 */
export const LOT_WINDOW = { MAINBOARD: { min: 10000, max: 15000 }, SME: { min: 100000, max: Infinity } };
export function lotEconomicsRows(reads) {
  const out = [];
  for (const r of reads ?? []) {
    if (!r || !r.slug || (r.status !== 'CLOSED' && r.status !== 'LISTED')) continue;
    const win = LOT_WINDOW[r.segment];
    const lot = Number(r.lotSize);
    const cap = Number(r.priceRangeMax);
    if (!win || !(lot > 0) || !(cap > 0)) continue;
    const value = lot * cap;
    if (value < win.min || value > win.max) {
      out.push({ check: 'lot_economics_window', slug: r.slug, detail: `${r.segment} lot ${lot} x cap ${cap} = ${value}, outside the SEBI window` });
    }
  }
  return out;
}

/**
 * E-cmp-capvsfinal W1: a priced IPO's stored issue price (listing performance) must lie inside its stored band.
 * An issue price above the cap or below the floor means one end is wrong (prod 16 Dec 2026: Runwal cap 302 under
 * issue price 305; Global Ocean Logistics 74-74 under 78). The single-price comparison uses the issue price, so
 * this reads the pair on the site itself. Input rows: { slug, status, priceRangeMin, priceRangeMax, issuePrice }.
 */
export function issuePriceBandRows(reads) {
  const out = [];
  for (const r of reads ?? []) {
    if (!r || !r.slug || (r.status !== 'CLOSED' && r.status !== 'LISTED')) continue;
    const price = Number(r.issuePrice);
    const cap = Number(r.priceRangeMax);
    const floor = Number(r.priceRangeMin);
    if (!(price > 0) || !(cap > 0)) continue;
    if (price > cap || (floor > 0 && price < floor)) {
      out.push({ check: 'issue_price_outside_band', slug: r.slug, detail: `${r.status}, band ${floor > 0 ? floor : '?'}-${cap}, issue price ${price}` });
    }
  }
  return out;
}

/**
 * E3: the registered office is printed on the cover of every RHP, DRHP and PROSPECTUS, so an IPO that has opened
 * (not UPCOMING) must carry a company address; a stored PIN code must be six digits starting 1-9 (the reader's rule).
 * Input rows: { slug, status, companyAddress, companyPincode } from the per-IPO detail read already made.
 */
export function issuerAddressRows(reads) {
  const out = [];
  for (const r of reads ?? []) {
    if (!r || !r.slug) continue;
    if (r.status !== 'UPCOMING' && String(r.companyAddress ?? '').trim() === '') {
      out.push({ check: 'issuer_address_blank', slug: r.slug, detail: `status ${r.status}, no company address` });
    }
    const pin = String(r.companyPincode ?? '').trim();
    if (pin !== '' && !/^[1-9]\d{5}$/.test(pin)) {
      out.push({ check: 'issuer_pincode_implausible', slug: r.slug, detail: `pincode "${pin}" is not six digits starting 1-9` });
    }
  }
  return out;
}

/**
 * E3c: NSE prints the tick size on an issue's page, so a MAINBOARD IPO that NSE lists, while it is OPEN or CLOSED
 * within 30 days of close (the NSE key window), must carry ipoDetails.tickSize (NSE is read from ipoDetails.exchanges or ipo.listingExchanges); a blank one means the NSE detail
 * rank answered nothing. Rows whose exchanges list does not include NSE are not judged.
 * Input rows: { slug, status, segment, closeDate, exchanges, listingExchanges, tickSize } from the per-IPO detail read; `now` is a Date.
 */
export function nseDetailTickSizeBlankRows(reads, now = new Date()) {
  const out = [];
  for (const r of reads ?? []) {
    if (!r || !r.slug || r.segment !== 'MAINBOARD') continue;
    const listed = [...(Array.isArray(r.exchanges) ? r.exchanges : []), ...(Array.isArray(r.listingExchanges) ? r.listingExchanges : [])];
    if (!listed.includes('NSE')) continue;
    let judged = r.status === 'OPEN';
    if (r.status === 'CLOSED') {
      const close = Date.parse(r.closeDate ?? '');
      judged = Number.isFinite(close) && now.getTime() - close <= 30 * 86400000;
    }
    if (judged && !(Number(r.tickSize) > 0)) {
      out.push({ check: 'nse_detail_tick_size_blank', slug: r.slug, detail: `status ${r.status}, NSE-listed, no tick size` });
    }
  }
  return out;
}

/**
 * Exceptions (B7): a difference the reference gets wrong, backed by evidence, is not a failure. Each entry is
 * { ipo (reference slug), field, site (the site value it excuses), reason, evidence (a document or exchange
 * source, never "Chittorgarh is wrong"), expires (YYYY-MM-DD) }. It excuses ONLY a 'differ' of that field while
 * the site value is still the recorded one and the entry has not expired: a changed site value, a blank, or a
 * lapsed date fails again. Returns the results with excused fields set to 'excepted', plus the list used.
 */
export function applyExceptions(results, exceptions, today) {
  const used = [];
  const bad = [];
  const valid = (exceptions ?? []).filter((e) => {
    const ok = e && e.ipo && e.field && e.site !== undefined && e.reason && e.evidence && /^\d{4}-\d{2}-\d{2}$/.test(String(e.expires ?? ''));
    if (!ok) bad.push(JSON.stringify(e));
    return ok;
  });
  const out = results.map((r) => ({
    ...r,
    fields: (r.fields ?? []).map((f) => {
      const e = valid.find((x) => x.ipo === (r.refSlug ?? r.name) && x.field === f.field);
      if (!e || f.verdict !== 'differ' || String(e.site) !== String(f.site) || e.expires < today) return f;
      used.push(`${e.ipo} ${e.field} site ${e.site}: ${e.reason} [${e.evidence}] until ${e.expires}`);
      return { ...f, verdict: 'excepted' };
    }),
  }));
  return { results: out, used, bad };
}

/** Roll per-row results up to counts per field and per verdict, keeping identities. */
export function summarize(results) {
  const byField = {};
  for (const r of results) {
    for (const f of r.fields ?? []) {
      const slot = (byField[f.field] ??= { match: 0, differ: [], blank_on_site: [], blank_on_reference: 0 });
      if (f.verdict === 'match') slot.match += 1;
      else if (f.verdict === 'blank_on_reference') slot.blank_on_reference += 1;
      else if (f.verdict === 'excepted') slot.match += 0;
      else slot[f.verdict].push({ name: r.name, reference: f.reference, site: f.site });
    }
  }
  return {
    referenceRows: results.length,
    missingOnSite: results.filter((r) => !r.siteSlug).map((r) => r.name),
    detailReadFailed: results.filter((r) => r.detailError).map((r) => ({ name: r.name, slug: r.siteSlug, cause: r.detailError })),
    byField,
  };
}

/**
 * Every failing statement of a report under a stable identity: one per missing IPO, per differing or
 * blank field of an IPO, per unread detail, per broken invariant. The IPO is identified by the
 * reference's own slug (a display name can be reworded, and two issues can share one); the value is
 * kept beside the key, never in it, so a difference that changes its numbers is the same open item.
 */
export function failureItems(report) {
  const items = new Map();
  for (const r of report?.results ?? []) {
    const id = r.refSlug ?? r.name;
    if (!r.siteSlug) items.set(`missing | ${id}`, { label: r.name });
    if (r.detailError) items.set(`unread | ${id}`, { label: r.name });
    for (const f of r.fields ?? []) {
      if (f.verdict === 'differ') items.set(`${f.field} differ | ${id}`, { label: r.name, reference: f.reference, site: f.site });
      else if (f.verdict === 'blank_on_site') items.set(`${f.field} blank | ${id}`, { label: r.name, reference: f.reference, site: null });
    }
  }
  for (const v of report?.invariants ?? []) {
    // The duplicate check names whichever row the list returned second; the page is the identity.
    const page = v.check === 'duplicate_reference_page' ? /page (\d+)/.exec(String(v.detail ?? ''))?.[1] : null;
    items.set(`invariant ${v.check} | ${page ? `page ${page}` : v.slug}`, { label: v.slug, detail: page ? null : (v.detail ?? null) });
  }
  return items;
}

/**
 * ` [site: "..."]` for every item whose wrong value can move: a differing field or an invariant's detail (D175).
 * Keyed both as printed by NEW (`key`) and by WORSE (`key (label)`).
 */
export function siteValueSuffixes(report) {
  const out = new Map();
  for (const [key, v] of failureItems(report)) {
    const value = v.site ?? v.detail;
    if (value === undefined || value === null) continue;
    const suffix = ` [site: ${JSON.stringify(String(value))}]`;
    out.set(key, suffix).set(`${key} (${v.label})`, suffix);
  }
  return out;
}

const comparedIds = (report) => new Set((report?.results ?? []).map((r) => r.refSlug ?? r.name));
const ipoOf = (key) => key.slice(key.indexOf(' | ') + 3);

/**
 * NEW / GONE / SAME against the last accepted run of the same slot (signal-ownership R3, OD-187).
 * GONE is split: `fixed` (the IPO is still compared and no longer fails) and `notCompared` (the IPO
 * left the comparison, which is not a fix). `changed` = still failing against the same reference
 * value, but the site value moved.
 */
export function diffAgainstBaseline(current, baseline) {
  const now = failureItems(current);
  const before = failureItems(baseline);
  const stillCompared = comparedIds(current);
  const gone = [...before.keys()].filter((k) => !now.has(k)).sort();
  // An invariant of an IPO that has left the window is no longer compared; that is not a fix (D223).
  const inScope = current.scopeSlugs ? new Set(current.scopeSlugs) : null;
  const left = (k) => (k.startsWith('invariant ') ? Boolean(inScope) && !k.startsWith('invariant duplicate_reference_page ') && !inScope.has(ipoOf(k)) : !stillCompared.has(ipoOf(k)));
  const changed = [];
  for (const [k, v] of now) {
    const b = before.get(k);
    if (b && 'site' in v && String(b.reference) === String(v.reference) && String(b.site) !== String(v.site)) changed.push(`${k}: site value was ${b.site}, now ${v.site}`);
  }
  // An IPO the accepted run never compared (it was created after the baseline) did not get worse: its wrong fields are labelled NEW-IPO, but the caller still fails on them (OD-187). Missing and unread stay in `added`.
  // Without a baseline that compared anything, every item stays NEW, as before. Invariants name a site slug, not a reference id, so they stay items.
  const baselineIds = comparedIds(baseline);
  const isNewIpo = (k) => baselineIds.size > 0 && !k.startsWith('invariant ') && !k.startsWith('missing | ') && !k.startsWith('unread | ') && !baselineIds.has(ipoOf(k));
  const addedAll = [...now.keys()].filter((k) => !before.has(k)).sort();
  const byIpo = new Map();
  for (const k of addedAll.filter(isNewIpo)) {
    const ipo = ipoOf(k);
    if (!byIpo.has(ipo)) byIpo.set(ipo, { ipo, label: now.get(k).label, items: [] });
    byIpo.get(ipo).items.push(k);
  }
  return {
    added: addedAll.filter((k) => !isNewIpo(k)),
    newIpos: [...byIpo.values()],
    fixed: gone.filter((k) => !left(k)),
    notCompared: gone.filter(left),
    changed: changed.sort(),
    same: [...now.keys()].filter((k) => before.has(k)).length,
  };
}

/**
 * Per-field failing count, earlier reading against current, resolved to IPO identities (signal-ownership R1:
 * a count is not a reading). A field is returned when an IPO got worse, even if fixes elsewhere keep its count level or
 * lower (E-redteam-count-offset), or when its count rose. `worse` = IPOs compared in both readings
 * that fail now and did not before; `newEntities` = IPOs the earlier reading never compared (created after it),
 * whose blanks are the population growing, not a stored value lost. A baseline that compared nothing has no
 * NEW ENTITY: every item stays `worse`. Missing, unread and invariant items are not fields and are not listed.
 */
export function fieldCountDelta(current, earlier) {
  const now = failureItems(current);
  const before = failureItems(earlier);
  const knownIds = comparedIds(earlier);
  const parse = (k) => /^(\S+) (blank|differ) \| /.exec(k);
  const groups = new Map();
  const slot = (field, kind) => {
    const g = `${field} ${kind}`;
    if (!groups.has(g)) groups.set(g, { field, kind, before: 0, after: 0, worse: [], newEntities: [] });
    return groups.get(g);
  };
  for (const k of before.keys()) { const m = parse(k); if (m) slot(m[1], m[2]).before += 1; }
  for (const k of now.keys()) {
    const m = parse(k);
    if (!m) continue;
    const g = slot(m[1], m[2]);
    g.after += 1;
    if (before.has(k)) continue;
    (knownIds.size > 0 && !knownIds.has(ipoOf(k)) ? g.newEntities : g.worse).push(ipoOf(k));
  }
  return [...groups.values()].filter((g) => g.worse.length > 0 || g.after > g.before).sort((a, b) => `${a.field} ${a.kind}`.localeCompare(`${b.field} ${b.kind}`))
    .map((g) => ({ ...g, worse: g.worse.sort(), newEntities: g.newEntities.sort() }));
}

/** Rows read on each side; a run that read far fewer than the accepted one compared less, it did not fix more. */
export function coverageShrank(current, baseline) {
  const out = [];
  // With a rolling window (D223) the reference count moves on its own, so it is judged by identity: every IPO of the
  // accepted run that is still inside today's window must be compared again. A baseline with no window is not judged so.
  const pairs = current?.window ? [['siteRows', 0.95]] : [['referenceRows', 0.9], ['siteRows', 0.95]];
  if (current?.window && baseline?.window) {
    const compared = comparedIds(current);
    const due = (baseline.results ?? []).filter((r) => isCurrentIpo({ openDate: r.openDate, closeDate: r.closeDate }, current.window.since));
    const lost = due.map((r) => r.refSlug ?? r.name).filter((id) => !compared.has(id));
    if (lost.length > due.length * 0.1) out.push(`IPOs still in the window and not compared now: ${lost.join(', ')}`);
  }
  for (const [name, floor] of pairs) {
    const was = baseline?.coverage?.[name];
    const is = current?.coverage?.[name];
    if (typeof was === 'number' && was > 0 && (typeof is !== 'number' || is < was * floor)) out.push(`${name}: ${is ?? 'unread'} now, ${was} in the accepted run`);
  }
  return out;
}

/**
 * OD-186 condition 1, by identity: every item that fails on the candidate slot and does not fail on
 * the other. A field of an IPO the other slot does not have at all is not counted against the
 * candidate (having the IPO with one wrong field is not worse than not having it).
 */
export function worseThan(candidate, other) {
  const theirs = failureItems(other);
  const worse = [];
  for (const [key, v] of failureItems(candidate)) {
    if (theirs.has(key)) continue;
    const isField = !key.startsWith('invariant ') && !key.startsWith('missing | ');
    if (isField && theirs.has(`missing | ${ipoOf(key)}`)) continue;
    if (isField && !comparedIds(other).has(ipoOf(key))) continue;
    worse.push(`${key} (${v.label})`);
  }
  return worse.sort();
}

/** Exit code of the guard: 0 clean, 1 NEW against the baseline, 3 worse than the other slot, 4 both. */
export function guardExitCode({ baselineNew, worse }) {
  // CHANGED items are counted by the caller into baselineNew: a moved wrong value is a new problem.
  if (baselineNew > 0 && worse > 0) return 4;
  if (baselineNew > 0) return 1;
  return worse > 0 ? 3 : 0;
}

/**
 * OD-240 (E-fin-kpi-stale): the KPI and valuation cards of a Chittorgarh IPO page, as numbers. Chittorgarh prints the
 * KPI table early and republishes it after the RHP, so a value stored while the IPO was upcoming can go stale.
 * Returns { roe, ronw, debtToEquity, preIpoEps, postIpoEps }, each an array of the printed numeric cells (empty cells
 * and non-numbers dropped), or null when the page prints no such row. Read from a real page fixture, never a typed format.
 */
export function parseKpiPage(html) {
  const text = String(html);
  const card = (marker) => {
    const i = text.indexOf(marker);
    if (i < 0) return { headers: [], rows: [] };
    const end = text.indexOf('</table>', i);
    const body = text.slice(i, end < 0 ? undefined : end);
    const clean = (c) => c.replace(/<!--.*?-->/gs, '').replace(/<[^>]+>/g, '').trim();
    const headers = [...(body.match(/<thead.*?<\/thead>/s)?.[0] ?? '').matchAll(/<th[^>]*>(.*?)<\/th>/gs)].map((m) => clean(m[1]));
    const rows = [...body.matchAll(/<tr>(.*?)<\/tr>/gs)].map((m) => {
      const cells = [...m[1].matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((c) => clean(c[1]));
      return { label: (cells[0] ?? '').toLowerCase(), cells: cells.slice(1) };
    }).filter((r) => r.label);
    return { headers, rows };
  };
  const num = (v) => (v === undefined || v === '' ? NaN : Number(String(v).replace(/[%,]/g, '')));
  const kpi = card('Key Performance Indicator');
  const val = card('IPO Valuation');
  // The scraper reads the latest 31-March column (chittorgarh-detail-financials.ts); a stub-period column is not the stored value.
  let idx = -1;
  let latest = 0;
  kpi.headers.slice(1).forEach((h, k) => {
    const m = /^Mar 31, (\d{4})$/.exec(h);
    if (m && Number(m[1]) > latest) { latest = Number(m[1]); idx = k; }
  });
  const pick = (card1, label) => {
    const row = card1.rows.find((r) => r.label === label);
    if (!row) return null;
    const cells = idx >= 0 ? [row.cells[idx]] : row.cells;
    const out = cells.map(num).filter((n) => Number.isFinite(n));
    return out.length > 0 ? out : null;
  };
  const eps = val.rows.find((r) => r.label.startsWith('eps'));
  const e = eps ? eps.cells.map(num) : [];
  return {
    roe: pick(kpi, 'roe'),
    ronw: pick(kpi, 'ronw'),
    debtToEquity: pick(kpi, 'debt/equity'),
    preIpoEps: Number.isFinite(e[0]) ? [e[0]] : null,
    postIpoEps: Number.isFinite(e[1]) ? [e[1]] : null,
  };
}

/**
 * OD-240 (E-fin-kpi-stale): a CLOSED or LISTED IPO whose stored roe, ronw, debt/equity or EPS matches NONE of the cells its
 * Chittorgarh page prints today is stale (the page was republished after the stored value was written). When the page prints
 * no ROE row, ROE is judged against RoNW (OD-164(e), OD-167). A value a document stated may legitimately differ from the page
 * (OD-73); such a row goes in the exceptions file with its evidence. A page with no KPI table, or a blank stored value, is not judged.
 * Input rows: { slug, status, stored: { roe, ronw, debtToEquity, preIpoEps, postIpoEps }, page: parseKpiPage(...) | null }.
 */
export function kpiStaleRows(reads) {
  const out = [];
  for (const r of reads ?? []) {
    if (!r || !r.slug || !r.page || (r.status !== 'CLOSED' && r.status !== 'LISTED')) continue;
    const bad = [];
    for (const f of ['roe', 'ronw', 'debtToEquity', 'preIpoEps', 'postIpoEps']) {
      const stored = r.stored?.[f];
      if (stored === null || stored === undefined || stored === '' || !Number.isFinite(Number(stored))) continue;
      const printed = r.page[f] ?? (f === 'roe' ? r.page.ronw : null);
      if (!printed || printed.length === 0) continue;
      if (!printed.some((p) => Math.abs(p - Number(stored)) < 0.006)) bad.push(`${f} stored ${Number(stored)}, page ${printed.join('/')}`);
    }
    if (bad.length > 0) out.push({ check: 'kpi_stale_vs_chittorgarh', slug: r.slug, detail: `${r.status}: ${bad.join('; ')}` });
  }
  return out;
}
