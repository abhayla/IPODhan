// READ-ONLY reference comparison: Chittorgarh report 82 (the reference source) against
// the public IPODhan API of one slot. It names every IPO and field that differs or is
// blank, never a bare count (signal-ownership R1).
//
//   node scripts/audit-reference-diff.mjs --base https://staging.ipodhan.com
//   node scripts/audit-reference-diff.mjs --base https://ipodhan.com --json out.json
// Only open, upcoming and closed-within-7-days IPOs are compared (D223, CLOSED_WITHIN_DAYS in lib/reference-diff.mjs).
//   --gate   exit 1 when an IPO is missing, a value differs, a value the reference states is
//            blank on the site, a detail read failed, or a whole-site invariant is broken
//   --baseline <json>        compare with the last accepted run of the SAME slot; print NEW / GONE /
//                            SAME by IPO and field, exit 1 when anything is NEW (OD-187 guard);
//                            exit 2 when this run read far fewer rows than the accepted one
//   --no-worse-than <json>   compare with a run of ANOTHER slot (staging against production); exit 1
//                            when an item fails here that does not fail there
//                            (OD-186 condition 1); exit 3 (4 when the baseline also has NEW items)
//
// GMP is never read (OD-172). Needs outbound access to webnodejs.chittorgarh.com; behind a
// proxy run with NODE_USE_ENV_PROXY=1 and NODE_EXTRA_CA_CERTS set.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { LISTING_PRICE_WINDOW_DAYS, listingPriceBlankRows, withStrandedClosedRows } from './lib/listing-price-coverage.mjs';
import { parseReport82Row, indexSiteRows, matchSiteRow, compareRow, summarize, siteInvariants, registrarBlankRows, lotBlankRows, faceValueBlankRows, lotEconomicsRows, issuePriceBandRows, issuerAddressRows, nseDetailTickSizeBlankRows, parseKpiPage, kpiStaleRows, smeSplit, summarizeSmeSplit, newStoredNetLegs, attachReferencePages, windowStart, isCurrentIpo, currentInvariants, CLOSED_WITHIN_DAYS, kpiCoverageShortfall, diffAgainstBaseline, fieldCountDelta, coverageShrank, lostFromWindow, applyExceptions, worseThan, guardExitCode, siteValueSuffixes } from './lib/reference-diff.mjs';

const REF_BASE = 'https://webnodejs.chittorgarh.com/cloud/report/data-read';
const REF_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Referer: 'https://www.chittorgarh.com/',
  Accept: 'application/json',
};

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, headers) {
  let res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  if (res.status === 429) {
    await sleep(5000);
    res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

/**
 * Report 82 is keyed by CALENDAR year (measured 2026-12-13: /2027/2027-28 is empty while
 * /2026/2026-27 and /2026/2025-26 return the same rows), and the range segment is ignored.
 * Walk until a page adds no new slug (the endpoint may repeat the full set on every page).
 */
async function fetchReport82(category, year, seen) {
  const range = `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
  for (let page = 1; page <= 200; page++) {
    const url = `${REF_BASE}/82/${page}/10/${year}/${range}/0/${category}/0?search=&v=15-11`;
    const body = await getJson(url, REF_HEADERS);
    let added = 0;
    for (const row of body.reportTableData ?? []) {
      const slug = row['~URLRewrite_Folder_Name'];
      if (slug && !seen.has(slug)) {
        seen.set(slug, row);
        added += 1;
      }
    }
    if (added === 0) return;
  }
  throw new Error(`report 82 ${category} ${year}: no end of data after 200 pages`);
}

async function fetchSiteList(base) {
  const rows = [];
  for (let page = 1; page <= 100; page++) {
    const body = await getJson(`${base}/api/ipos?limit=100&page=${page}&sortBy=openDate&sortOrder=desc`);
    await sleep(350);
    rows.push(...(body.data ?? []));
    if (!body.pagination?.hasMore) return rows;
  }
  throw new Error('site list: no end of data after 100 pages');
}

async function fetchHistoryList(base, now) {
  // The history list is newest listing first and holds every LISTED IPO; only the last LISTING_PRICE_WINDOW_DAYS
  // can count, so stop once a page ends older than that. The page cap is a backstop, not the normal exit.
  const oldest = new Date(now.getTime() - (LISTING_PRICE_WINDOW_DAYS + 1) * 86_400_000).toISOString().slice(0, 10);
  const rows = [];
  for (let page = 1; page <= 20; page++) {
    const body = await getJson(`${base}/api/ipos/history?limit=100&page=${page}`);
    await sleep(350);
    const data = body.data ?? [];
    rows.push(...data);
    const last = String(data[data.length - 1]?.listingDate ?? '').slice(0, 10);
    if (!body.pagination?.hasMore || (last && last < oldest)) {
      if (rows.length === 0) throw new Error('history list: the site returned no rows, so listing prices could not be judged');
      return rows;
    }
  }
  throw new Error('history list: no end of data after 20 pages');
}

// OD-240: returns { page } (null when the page prints no KPI table) or { error } when it could not be read at all.
async function readKpiPage(url) {
  if (!/^https:\/\/www\.chittorgarh\.com\//.test(url)) return { error: 'page link is not a chittorgarh.com page' };
  try {
    const res = await fetch(url, { headers: { 'User-Agent': REF_HEADERS['User-Agent'] }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    const html = await res.text();
    return { page: html.includes('Key Performance Indicator') ? parseKpiPage(html) : null };
  } catch (err) {
    return { error: err?.cause?.code ?? err?.message ?? 'fetch failed' };
  }
}

async function main() {
  const base = String(arg('base', 'https://staging.ipodhan.com')).replace(/\/$/, '');
  const jsonOut = arg('json', null);
  const gate = process.argv.includes('--gate');
  const now = new Date();
  const since = windowStart(now);

  // Report 82 is keyed by the opening year: an IPO still in the window may have opened last year, and an
  // announced one may open next year.
  const seen = new Map();
  const oldestYear = new Date(now.getTime() - 60 * 86_400_000).getUTCFullYear();
  for (let year = now.getUTCFullYear() + 1; year >= oldestYear; year--) {
    for (const category of ['mainboard', 'sme']) await fetchReport82(category, year, seen);
  }
  const refRaw = [...seen.values()];
  if (refRaw.length === 0) throw new Error('report 82 returned no rows: the reference is unreadable, not empty');
  const allRefs = refRaw.map(parseReport82Row);
  const parsedRefs = allRefs.filter((r) => !r.openDate || isCurrentIpo(r, since));
  // An IPO announced with no open date has nothing to show and cannot be identified (OD-35: a row is told apart by its
  // open date; the scraper skips it). It is named here, never counted as missing, until a date is printed.
  const undated = parsedRefs.filter((r) => !r.openDate);
  const refs = parsedRefs.filter((r) => r.openDate);
  if (refs.length === 0) throw new Error(`no open, upcoming or recently closed IPO (since ${since}) in report 82: nothing to compare is a failure, not a pass`);
  console.log(`Announced with no open date yet (${undated.length}, not expected on site): ${undated.map((r) => r.name).join('; ') || 'none'}`);

  const siteRows = attachReferencePages(await fetchSiteList(base), allRefs);
  const index = indexSiteRows(siteRows);
  const invariants = siteInvariants(siteRows);
  // B22: report 82 carries no listing price, so a missing one is a site-side invariant by slug (A38: 98 blank for weeks).
  const history = await fetchHistoryList(base, now);
  const closedRows = siteRows.filter((r) => r.status === 'CLOSED');
  invariants.push(...listingPriceBlankRows(withStrandedClosedRows(history, closedRows), now));
  const results = [];
  const registrarReads = [];
  const lotReads = [];
  const priceReads = [];
  const addressReads = [];
  const tickReads = [];
  const kpiReads = [];
  const kpiUnread = [];
  const kpiNoTable = [];
  for (const ref of refs) {
    const site = matchSiteRow(ref, index);
    if (!site) {
      results.push({ name: ref.name, refSlug: ref.refSlug, openDate: ref.openDate, closeDate: ref.closeDate, siteSlug: null, fields: [] });
      continue;
    }
    let details;
    let issuePrice = null;
    let detailError = null;
    try {
      const body = await getJson(`${base}/api/ipos/${encodeURIComponent(site.slug)}`);
      details = body.ipoDetails ?? null;
      issuePrice = body.listingPerformance?.issuePrice ?? null;
      registrarReads.push({ slug: site.slug, status: site.status, registrar: body.ipo?.registrar ?? null });
      priceReads.push({ slug: site.slug, status: site.status, priceRangeMin: body.ipo?.priceRangeMin ?? null, priceRangeMax: body.ipo?.priceRangeMax ?? null, issuePrice });
      lotReads.push({ slug: site.slug, status: site.status, segment: body.ipo?.segment ?? null, lotSize: body.ipo?.lotSize ?? null, faceValue: body.ipo?.faceValue ?? null, priceRangeMax: body.ipo?.priceRangeMax ?? null });
      tickReads.push({ slug: site.slug, status: site.status, segment: body.ipo?.segment ?? null, closeDate: body.ipo?.closeDate ?? null, exchanges: body.ipoDetails?.exchanges ?? null, listingExchanges: body.ipo?.listingExchanges ?? null, tickSize: body.ipoDetails?.tickSize ?? null });
      addressReads.push({ slug: site.slug, status: site.status, companyAddress: body.ipoDetails?.companyAddress ?? null, companyPincode: body.ipoDetails?.companyPincode ?? null });
      if (site.status === 'CLOSED' || site.status === 'LISTED') {
        // OD-240: the stored KPI against the Chittorgarh page of the same IPO (a failed page read is not judged, never a pass).
        const pageUrl = site.verifierUrl;
        const read = pageUrl ? await readKpiPage(pageUrl) : { page: null };
        if (pageUrl) await sleep(350);
        if (read.error) kpiUnread.push({ check: 'kpi_page_unread', slug: site.slug, detail: `${site.status}: Chittorgarh page not read (${read.error}); its KPI was not judged` });
        else if (!read.page) kpiNoTable.push(site.slug);
        kpiReads.push({ slug: site.slug, status: site.status, stored: body.financialData ?? {}, page: read.page ?? null });
      }
    } catch (err) {
      detailError = err.message;
    }
    results.push({ name: ref.name, refSlug: ref.refSlug, openDate: ref.openDate, closeDate: ref.closeDate, siteSlug: site.slug, status: site.status, detailError, fields: compareRow(ref, site, details, issuePrice), smeSplit: smeSplit(ref, details) ?? undefined });
    await sleep(350);
  }

  // A17: report 82 carries no registrar, so a blank one is a site-side invariant by slug (read from the detail already fetched).
  invariants.push(...registrarBlankRows(registrarReads));
  // OD-201 (A17): the same for a blank lot size of CLOSED/LISTED rows.
  invariants.push(...lotBlankRows(lotReads));
  // OD-243: a blank face value of an opened IPO.
  invariants.push(...faceValueBlankRows(lotReads));
  // E-fl-lot-3: a stored lot x cap outside the SEBI window (a wrong lot report 82 cannot show).
  invariants.push(...lotEconomicsRows(lotReads));
  invariants.push(...issuePriceBandRows(priceReads));
  // E3: blank company address of an opened IPO, and a PIN that is not six digits.
  invariants.push(...issuerAddressRows(addressReads));
  // E3c: NSE-listed MAINBOARD IPO (open or closed within 30 days) with no tick size: the NSE detail rank answered nothing.
  invariants.push(...nseDetailTickSizeBlankRows(tickReads, now));
  // OD-240 (E-fin-kpi-stale): a stored KPI the Chittorgarh page no longer prints.
  invariants.push(...kpiStaleRows(kpiReads));
  // Signal-ownership R1/R6: a page that could not be read is named with its cause, never a silent pass.
  invariants.push(...kpiUnread);
  const kpiJudged = kpiReads.length - kpiUnread.length - kpiNoTable.length;
  console.log(`KPI check: ${kpiJudged} of ${kpiReads.length} CLOSED/LISTED pages judged, ${kpiUnread.length} unread, ${kpiNoTable.length} print no KPI table${kpiNoTable.length ? ` (${kpiNoTable.join('; ')})` : ''}`);
  const scopeSlugs = new Set([...results.map((r) => r.siteSlug).filter(Boolean), ...siteRows.filter((r) => isCurrentIpo(r, since)).map((r) => r.slug)]);
  invariants.splice(0, invariants.length, ...currentInvariants(invariants, scopeSlugs));
  const exceptionsPath = arg('exceptions', fileURLToPath(new URL('../docs/reviews/reference-diff-exceptions.json', import.meta.url)));
  let exceptionList = [];
  try { exceptionList = JSON.parse(readFileSync(exceptionsPath, 'utf8')); } catch { /* no file: no exceptions */ }
  const today = now.toISOString().slice(0, 10);
  const excepted = applyExceptions(results, exceptionList, today);
  results.splice(0, results.length, ...excepted.results);
  const summary = summarize(results);
  const version = await getJson(`${base}/api/version`).catch(() => null);
  const report = { base, sha: version?.data?.sha ?? null, measuredAt: now.toISOString(), window: { closedWithinDays: CLOSED_WITHIN_DAYS, since }, scopeSlugs: [...scopeSlugs], coverage: { referenceRows: refs.length, siteRows: siteRows.length }, summary, invariants, smeSplit: summarizeSmeSplit(results), results };
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2));

  console.log(`Reference diff: Chittorgarh report 82 vs ${base} (sha ${report.sha ?? 'unread'}), open, upcoming or closed since ${since}`);
  console.log(`Reference rows in scope: ${summary.referenceRows}`);
  console.log(`Missing on site (${summary.missingOnSite.length}): ${summary.missingOnSite.join('; ') || 'none'}`);
  let differing = 0;
  let blank = 0;
  for (const [field, s] of Object.entries(summary.byField)) {
    differing += s.differ.length;
    blank += s.blank_on_site.length;
    console.log(`\n${field}: ${s.match} match, ${s.differ.length} differ, ${s.blank_on_site.length} blank on site, ${s.blank_on_reference} blank on reference`);
    for (const d of s.differ) console.log(`  DIFFER ${d.name}: reference ${d.reference} vs site ${d.site}`);
    for (const d of s.blank_on_site) console.log(`  BLANK  ${d.name}: reference ${d.reference}`);
  }
  for (const u of excepted.used) console.log(`  EXCEPTED ${u}`);
  for (const b of excepted.bad) console.error(`  BAD EXCEPTION (missing ipo, field, site, reason, evidence or expires; ignored): ${b}`);
  console.log(`\nDetail reads failed (${summary.detailReadFailed.length}):`);
  for (const d of summary.detailReadFailed) console.log(`  FAILED ${d.name} (${d.slug}): ${d.cause}`);
  console.log(`\nWhole-site invariants broken (${invariants.length}):`);
  for (const v of invariants) console.log(`  ${v.check} ${v.slug}: ${v.detail}`);
  console.log(`\nSME net legs stored (the list figure without the market maker part) (${report.smeSplit.storedNet.length}): ${report.smeSplit.storedNet.join('; ') || 'none'}`);
  console.log(`SME two-leg splits blank on site (counted only, the list cannot state them) (${report.smeSplit.blankTwoLeg.length}): ${report.smeSplit.blankTwoLeg.join('; ') || 'none'}`);
  const kpiShort = kpiCoverageShortfall({ total: kpiReads.length, judged: kpiJudged });
  if (kpiShort) {
    console.error(`\nCOVERAGE FAIL: ${kpiShort}`);
    process.exit(2);
  }
  let baselineNew = 0;
  let worseCount = 0;
  const baselinePath = arg('baseline', null);
  const shown = siteValueSuffixes(report);
  console.log('SITE VALUES: printed with each NEW and WORSE item');
  if (baselinePath) {
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
    const shrank = coverageShrank(report, baseline);
    if (shrank.length > 0) {
      console.error(`\nCOVERAGE FAIL: this run compared less than the accepted run, so it proves nothing (${shrank.join('; ')})`);
      process.exit(2);
    }
    const d = diffAgainstBaseline(report, baseline);
    console.log(`\nAgainst baseline ${baselinePath}: ${d.added.length} NEW, ${d.newIpos.length} NEW IPO(s) first compared after the baseline, ${d.fixed.length} FIXED, ${d.notCompared.length} no longer compared, ${d.changed.length} CHANGED, ${d.same} SAME`);
    for (const k of d.added) console.log(`  NEW  ${k}${shown.get(k) ?? ''}`);
    // A new IPO is listed under its own label, not as a worsened field, but its failures still fail the run (OD-187); the baseline is stored only when they are fixed or accepted.
    for (const n of d.newIpos) console.log(`  NEW-IPO ${n.ipo} (${n.label}): ${n.items.length} failing item(s): ${n.items.join(', ')}`);
    for (const k of d.changed) console.log(`  CHANGED ${k}`);
    const lost = lostFromWindow(report, baseline);
    for (const id of lost) console.log(`  NEW  not_compared | ${id}`);
    for (const k of d.fixed) console.log(`  FIXED ${k}`);
    for (const k of d.notCompared) console.log(`  NOT-COMPARED ${k}`);
    // A count is not a reading (signal-ownership R1): a rise in a field's failing count is printed with the IPOs behind it, split into WORSE (compared in both runs) and NEW-ENTITY (created after the baseline).
    for (const c of fieldCountDelta(report, baseline)) console.log(`  COUNT ${c.field} ${c.kind}: ${c.before} -> ${c.after} | WORSE (in both runs): ${c.worse.join(', ') || 'none'} | NEW-ENTITY (not in baseline): ${c.newEntities.join(', ') || 'none'}`);
    const newNet = newStoredNetLegs(report, baseline);
    for (const k of newNet) console.log(`  NEW  sme_net_leg ${k}`);
    baselineNew = d.added.length + d.changed.length + d.newIpos.reduce((n, i) => n + i.items.length, 0) + newNet.length + lost.length;
    if (baselineNew > 0) console.error(`BASELINE FAIL: ${baselineNew} failing item(s) are NEW or CHANGED since the last accepted run (each named above)`);
  }
  const otherPath = arg('no-worse-than', null);
  if (otherPath) {
    const other = JSON.parse(readFileSync(otherPath, 'utf8'));
    const worse = worseThan(report, other);
    console.log(`\nAgainst ${other.base ?? otherPath} (measured ${other.measuredAt ?? 'unknown'}): ${worse.length} item(s) worse`);
    for (const w of worse) console.log(`  WORSE ${w}${shown.get(w) ?? ''}`);
    worseCount = worse.length;
    if (worseCount > 0) console.error(`NO-WORSE FAIL: ${base} fails on ${worseCount} item(s) that ${other.base ?? otherPath} does not (each named above)`);
  }
  const failures = summary.missingOnSite.length + differing + blank + summary.detailReadFailed.length + invariants.length;
  if (gate && failures > 0) {
    console.error(`\nGATE FAIL: ${summary.missingOnSite.length} missing, ${differing} differing, ${blank} blank on site, ${summary.detailReadFailed.length} unread, ${invariants.length} invariants broken (each named above)`);
    process.exit(1);
  }
  const code = guardExitCode({ baselineNew, worse: worseCount });
  if (code !== 0) process.exit(code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`audit-reference-diff: ${err.message}${err.cause ? ` (cause: ${err.cause.message ?? err.cause})` : ''}`);
    process.exit(2);
  });
}
