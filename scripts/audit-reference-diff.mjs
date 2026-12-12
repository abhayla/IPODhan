// READ-ONLY reference comparison: Chittorgarh report 82 (the reference source) against
// the public IPODhan API of one slot. It names every IPO and field that differs or is
// blank, never a bare count (signal-ownership R1).
//
//   node scripts/audit-reference-diff.mjs --base https://staging.ipodhan.com
//   node scripts/audit-reference-diff.mjs --base https://ipodhan.com --since-days 90 --json out.json
//   --gate   exit 1 when any IPO is missing or any compared value differs
//
// GMP is never read (OD-172). Needs outbound access to webnodejs.chittorgarh.com; behind a
// proxy run with NODE_USE_ENV_PROXY=1 and NODE_EXTRA_CA_CERTS set.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseReport82Row, indexSiteRows, matchSiteRow, compareRow, summarize } from './lib/reference-diff.mjs';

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

async function getJson(url, headers) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

function fiscalYear(date) {
  const y = date.getUTCMonth() >= 3 ? date.getUTCFullYear() : date.getUTCFullYear() - 1;
  return { year: y, range: `${y}-${String((y + 1) % 100).padStart(2, '0')}` };
}

/** Walk report 82 until a page adds no new slug (the endpoint may repeat the full set on every page). */
async function fetchReport82(category, fy) {
  const seen = new Map();
  for (let page = 1; page <= 200; page++) {
    const url = `${REF_BASE}/82/${page}/10/${fy.year}/${fy.range}/0/${category}/0?search=&v=15-11`;
    const body = await getJson(url, REF_HEADERS);
    const rows = body.reportTableData ?? [];
    let added = 0;
    for (const row of rows) {
      const slug = row['~URLRewrite_Folder_Name'];
      if (slug && !seen.has(slug)) {
        seen.set(slug, row);
        added += 1;
      }
    }
    if (added === 0) return [...seen.values()];
  }
  throw new Error(`report 82 ${category}: no end of data after 200 pages`);
}

async function fetchSiteList(base) {
  const rows = [];
  for (let page = 1; page <= 100; page++) {
    const body = await getJson(`${base}/api/ipos?limit=100&page=${page}&sortBy=openDate&sortOrder=desc`);
    rows.push(...(body.data ?? []));
    if (!body.pagination?.hasMore) return rows;
  }
  throw new Error('site list: no end of data after 100 pages');
}

async function main() {
  const base = String(arg('base', 'https://staging.ipodhan.com')).replace(/\/$/, '');
  const sinceDays = Number(arg('since-days', '60'));
  const jsonOut = arg('json', null);
  const gate = process.argv.includes('--gate');
  const now = new Date();
  const cutoff = new Date(now.getTime() - sinceDays * 86400000).toISOString().slice(0, 10);

  const fy = fiscalYear(now);
  const refRaw = [...(await fetchReport82('mainboard', fy)), ...(await fetchReport82('sme', fy))];
  if (refRaw.length === 0) throw new Error('report 82 returned no rows: the reference is unreadable, not empty');
  // In scope: opened on or after the cutoff, or not opened yet.
  const refs = refRaw.map(parseReport82Row).filter((r) => !r.openDate || r.openDate >= cutoff);

  const index = indexSiteRows(await fetchSiteList(base));
  const results = [];
  for (const ref of refs) {
    const site = matchSiteRow(ref, index);
    if (!site) {
      results.push({ name: ref.name, refSlug: ref.refSlug, siteSlug: null, fields: [] });
      continue;
    }
    let details;
    try {
      details = (await getJson(`${base}/api/ipos/${site.slug}`)).ipoDetails ?? null;
    } catch (err) {
      console.error(`detail read failed for ${site.slug}: ${err.message}`);
    }
    results.push({ name: ref.name, refSlug: ref.refSlug, siteSlug: site.slug, status: site.status, fields: compareRow(ref, site, details) });
    await new Promise((r) => setTimeout(r, 150));
  }

  const summary = summarize(results);
  const version = await getJson(`${base}/api/version`).catch(() => null);
  const report = { base, sha: version?.data?.sha ?? null, measuredAt: now.toISOString(), sinceDays, summary, results };
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2));

  console.log(`Reference diff: Chittorgarh report 82 vs ${base} (sha ${report.sha ?? 'unread'}), IPOs opened since ${cutoff} or upcoming`);
  console.log(`Reference rows in scope: ${summary.referenceRows}`);
  console.log(`Missing on site (${summary.missingOnSite.length}): ${summary.missingOnSite.join('; ') || 'none'}`);
  let differing = 0;
  for (const [field, s] of Object.entries(summary.byField)) {
    differing += s.differ.length;
    console.log(`\n${field}: ${s.match} match, ${s.differ.length} differ, ${s.blank_on_site.length} blank on site, ${s.blank_on_reference} blank on reference`);
    for (const d of s.differ) console.log(`  DIFFER ${d.name}: reference ${d.reference} vs site ${d.site}`);
    for (const d of s.blank_on_site) console.log(`  BLANK  ${d.name}: reference ${d.reference}`);
  }
  if (gate && (summary.missingOnSite.length > 0 || differing > 0)) {
    console.error(`\nGATE FAIL: ${summary.missingOnSite.length} missing, ${differing} differing values (named above)`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`audit-reference-diff: ${err.message}${err.cause ? ` (cause: ${err.cause.message ?? err.cause})` : ''}`);
    process.exit(2);
  });
}
