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

export function listingDateStated(row) {
  const cell = String(row['Listing Date'] ?? '');
  return stripTags(cell) !== '' && !/<span[^>]*>\s*T\s*<\/span>/i.test(cell);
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
    // `~ListingDate` is filled with a tentative date while the displayed cell is blank
    // or carries the "T" badge; only a displayed, unbadged date is a stated one.
    listingDate: listingDateStated(row) ? isoDate(row['~ListingDate']) : null,
    compareName: stripTags(row['~compare_name'] ?? ''),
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
  for (const r of siteRows) {
    const m = String(r.verifierUrl ?? '').match(/chittorgarh\.com\/ipo\/([^/]+)\//);
    const entry = { row: r, refSlug: m ? m[1] : null };
    if (m && !bySlug.has(m[1])) bySlug.set(m[1], entry);
    const k = nameKey(r.companyName);
    if (k && !byName.has(k)) byName.set(k, entry);
  }
  return { bySlug, byName };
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
  return null;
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
    // The document's gross leg may carry any part of the firm reservation.
    const tol = (a) => Math.max(0.05, Math.abs(a) * 0.005);
    const sameLeg = (a, b) => b >= a - tol(a) && b <= a + ref.firmReservationCr + tol(a);
    const leg = (field, r, siteRaw) => {
      const s = rupeesToCrore(siteRaw);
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
    if (m) {
      if (seen.has(m[1])) out.push({ check: 'duplicate_reference_page', slug: r.slug, detail: `same Chittorgarh page ${m[1]} as ${seen.get(m[1])}` });
      else seen.set(m[1], r.slug);
    }
  }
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
    detailReadFailed: results.filter((r) => r.detailError).map((r) => ({ name: r.name, slug: r.siteSlug, cause: r.detailError })),
    byField,
  };
}

/**
 * Every failing statement of a report as a stable identity: one per missing IPO, per differing or
 * blank field of an IPO, per unread detail, per broken invariant. Values are left out of the key, so
 * a difference that changes its numbers is still the same open item.
 */
export function failureKeys(report) {
  const keys = new Set();
  const summary = report?.summary ?? {};
  for (const name of summary.missingOnSite ?? []) keys.add(`missing | ${name}`);
  for (const d of summary.detailReadFailed ?? []) keys.add(`unread | ${d.name}`);
  for (const [field, s] of Object.entries(summary.byField ?? {})) {
    for (const d of s.differ ?? []) keys.add(`${field} differ | ${d.name}`);
    for (const d of s.blank_on_site ?? []) keys.add(`${field} blank | ${d.name}`);
  }
  for (const v of report?.invariants ?? []) keys.add(`invariant ${v.check} | ${v.slug}`);
  return keys;
}

/** NEW / GONE / SAME against the last accepted run of the same slot (signal-ownership R3, OD-187). */
export function diffAgainstBaseline(current, baseline) {
  const now = failureKeys(current);
  const before = failureKeys(baseline);
  return {
    added: [...now].filter((k) => !before.has(k)).sort(),
    gone: [...before].filter((k) => !now.has(k)).sort(),
    same: [...now].filter((k) => before.has(k)).length,
  };
}

/** Count of failing statements per group: `missing`, `unread`, `invariants`, and each compared field. */
export function failureCounts(report) {
  const counts = {};
  for (const key of failureKeys(report)) {
    const head = key.split(' | ')[0];
    const group = head.startsWith('invariant ') ? 'invariants' : head.replace(/ (differ|blank)$/, '');
    counts[group] = (counts[group] ?? 0) + 1;
  }
  return counts;
}

/**
 * OD-186 condition 1: the candidate slot is no worse than the other slot. A group is worse when it
 * holds more failing statements; an invariant is worse when the other slot does not break it too.
 */
export function worseThan(candidate, other) {
  const mine = failureCounts(candidate);
  const theirs = failureCounts(other);
  const worse = [];
  for (const [group, n] of Object.entries(mine)) {
    if (group !== 'invariants' && n > (theirs[group] ?? 0)) worse.push(`${group}: ${n} here, ${theirs[group] ?? 0} there`);
  }
  const theirInvariants = failureKeys(other);
  for (const key of failureKeys(candidate)) {
    if (key.startsWith('invariant ') && !theirInvariants.has(key)) worse.push(`${key}: broken here, not there`);
  }
  return worse.sort();
}
