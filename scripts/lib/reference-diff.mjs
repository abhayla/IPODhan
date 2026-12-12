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

function isoDate(v) {
  if (!v) return null;
  const m = String(v).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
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
    openDate: isoDate(row['~Issue_Open_Date']),
    closeDate: isoDate(row['~IssueCloseDate']),
    listingDate: isoDate(row['~ListingDate']),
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

/** Index site rows by the Chittorgarh slug in verifierUrl, and by name key. */
export function indexSiteRows(siteRows) {
  const bySlug = new Map();
  const byName = new Map();
  for (const r of siteRows) {
    const m = String(r.verifierUrl ?? '').match(/chittorgarh\.com\/ipo\/([^/]+)\//);
    if (m) bySlug.set(m[1], r);
    const k = nameKey(r.companyName);
    if (k && !byName.has(k)) byName.set(k, r);
  }
  return { bySlug, byName };
}

export function matchSiteRow(ref, index) {
  return index.bySlug.get(ref.refSlug) ?? index.byName.get(nameKey(ref.name)) ?? null;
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
export function compareRow(ref, site, details) {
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
  add('priceMax', ref.priceMax, num(site.priceRangeMax), sameRupee);
  add('issueSizeCr', ref.issueSizeCr, rupeesToCrore(site.issueSize), sameCrore);
  if (details !== undefined) {
    add('issueType', ref.issueType, details?.issueType ?? null, sameText);
    const sameFresh = (a, b) => sameCrore(a, b) || (ref.firmReservationCr > 0 && sameCrore(a + ref.firmReservationCr, b));
    add('freshIssueCr', ref.freshIssueCr, rupeesToCrore(details?.freshIssue), sameFresh);
    add('ofsIssueCr', ref.ofsIssueCr, rupeesToCrore(details?.ofsIssue), sameCrore);
  }
  // An impossible pair is wrong whatever the reference says (class of the Svatantra defect).
  const o = isoDate(site.openDate);
  const c = isoDate(site.closeDate);
  if (o && c && o > c) out.push({ field: 'openAfterClose', reference: null, site: `${o} > ${c}`, verdict: 'differ' });
  return out;
}

/** Roll per-row results up to counts per field and per verdict, keeping identities. */
export function summarize(results) {
  const byField = {};
  for (const r of results) {
    for (const f of r.fields ?? []) {
      const slot = (byField[f.field] ??= { match: 0, differ: [], blank_on_site: [], blank_on_reference: 0 });
      if (f.verdict === 'match') slot.match += 1;
      else if (f.verdict === 'blank_on_reference') slot.blank_on_reference += 1;
      else slot[f.verdict].push({ name: r.name, reference: f.reference, site: f.site });
    }
  }
  return {
    referenceRows: results.length,
    missingOnSite: results.filter((r) => !r.siteSlug).map((r) => r.name),
    byField,
  };
}
