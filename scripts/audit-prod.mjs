#!/usr/bin/env node
/**
 * Production audit — objective, repeatable health + data-integrity check.
 *
 * Turns the manual production review into a script so "iterate until clean"
 * is measurable, not vibes. Read-only: hits the live site + public/admin APIs,
 * never writes. Exit 0 = all checks pass, exit 1 = at least one failure.
 *
 * Usage:
 *   node scripts/audit-prod.mjs                 # against https://ipodhan.com
 *   BASE_URL=http://localhost:3001 node scripts/audit-prod.mjs
 *   ADMIN_API_TOKEN=xxx node scripts/audit-prod.mjs   # enables admin checks
 *
 * Checks map to the GitHub issues filed 2026-06-12 (#2–#14).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { istDayIso } from './lib/ist-day.mjs';
import {
  checkSitemapCompleteness,
  checkDuplicateSlugs,
  checkTitleCollisions,
  nextIpoSlugsPage,
} from './lib/seo-surface-checks.mjs';
import { bisectDefaultParameter, buildSample } from './lib/cache-poison-bisect.mjs';
import { listingPriceCoverage, withStrandedClosedRows, CLOSED_LIST_MAX_PAGES } from './lib/listing-price-coverage.mjs';
import { noPublicGmpHit } from './lib/no-public-gmp.mjs';
import { FIRST_HTML_ROUTES, firstHtmlPendingHit } from './lib/first-html-boundaries.mjs';
import { canonicalHit } from './lib/self-canonical.mjs';
import { jsonLdHit } from './lib/json-ld-in-html.mjs';
import { hubMissingRows, hubMissingLine } from './lib/hub-live-coverage.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');

const BASE = (process.env.BASE_URL || 'https://ipodhan.com').replace(/\/$/, '');
const ADMIN_TOKEN = process.env.ADMIN_API_TOKEN || '';
const TIMEOUT_MS = 20000;

const results = [];
function record(name, pass, detail) {
  results.push({ name, pass, detail });
  const tag = pass ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${name}${detail ? ' — ' + detail : ''}`);
}

async function get(path, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(BASE + path, {
      signal: ctrl.signal,
      headers: ADMIN_TOKEN && opts.admin ? { Authorization: `Bearer ${ADMIN_TOKEN}` } : {},
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, text, json };
  } finally {
    clearTimeout(t);
  }
}

// T-297 (gap G1) — FABRICATION FINGERPRINTS.
//
// The seed-name list below is an exact-match blocklist: it only catches the
// specific fabricated names we already know about, and only in the IPO API.
// Two separate incidents got past it because the fabricated rows were on a
// DIFFERENT endpoint and carried DIFFERENT invented names:
//   * T-264 P1-1 — 39/54 registrar rows fabricated in prod (Alpha/Beta/Gamma,
//     each duplicated 13x) with the placeholder phone 022-12345678.
//   * T-272 P1-2 — /api/registrars served 41 rows while the DB held 15; the 26
//     extras were unit-test fixtures left in a 7-day Redis key after an
//     integration suite was pointed at the production database.
// An investor could call an invented phone number to chase a real allotment.
//
// These patterns match the SHAPE of test/placeholder data rather than a
// specific string, so a new fixture leak is caught the first time it ships.
// T-272's own verdict specified this check ("no registrar name matches
// ^(Alpha|Beta|Gamma|Test)") and estimated it would have caught the incident
// within 30 minutes. It was never built until now.
const FABRICATION_PATTERNS = [
  // Greek-letter fixtures are ONLY matched next to "Registrar". Real Indian
  // listed companies are called Delta Corp, Alpha Logic Industries, Beta Drugs —
  // a broader Greek-letter rule would false-positive on genuine issuers. No real
  // SEBI-registered registrar is named Alpha/Beta/Gamma Registrar, and that is
  // the exact fixture shape both incidents shipped.
  { label: 'fixture registrar name',
    re: /\b(Alpha|Beta|Gamma|Delta|Omega)\s+Registrar\b/i },
  // Unambiguous test tokens next to any business-entity word. "Test Industries"
  // is not a company anyone floats an IPO for.
  { label: 'fixture-shaped name',
    re: /\b(Test|Demo|Sample|Dummy|Example|Placeholder|Foo|Bar)\s+(Registrar|Enterprises?|Technologies|Services|Company|Corp|Ltd|Limited|Industries|Solutions)\b/i },
  // Placeholder phone numbers — sequential/reverse-sequential digit runs behind
  // an Indian STD code. 022-12345678 and 011-87654321 both shipped to prod.
  { label: 'placeholder phone', re: /\b0\d{2,3}[-\s]?(12345678|87654321|11111111|00000000|1234567890)\b/ },
  // Placeholder domains in emails or allotment links.
  { label: 'placeholder domain', re: /\b(?:https?:\/\/(?:www\.)?|@)(?:example|test|demo|sample|localhost|alpharegistrar|betaregistrar|gammaregistrar)\.(?:com|org|net|in)\b/i },
];

// Endpoints whose payloads must be free of fabrication fingerprints. Registrars
// is first because that is where both known incidents landed and because a fake
// "check your allotment" link is the highest-trust-damage row on the site.
const FABRICATION_ENDPOINTS = [
  '/api/registrars',
  '/api/ipos?limit=100',
  '/api/ipos/listings',
];

// Seed/dummy company names that must never appear in production (GitHub #5).
const SEED_NAMES = [
  'Modern Enterprises', 'Smart Hospitality', 'Innovative Pharmaceuticals',
  'Technology Group Ltd', 'United Electronics Holdings', 'Progressive Financial Services',
  'Tech Innovations Ltd', 'Green Energy Solutions', 'Healthcare Plus India',
  'Digital Finance Ltd', 'Manufacturing Excellence', 'Progressive Electronics',
  'Prime Packaging', 'Dynamic Renewable Energy',
];

// Pages that must render 200 (subset of the route inventory; the full sweep is in CI).
const PUBLIC_ROUTES = [
  '/', '/dashboard', '/history', '/mainboard-ipos', '/sme-ipos',
  '/mainboard-ipo-listings', '/sme-ipo-listings', '/mainboard-ipo-performance-tracker',
  '/mainboard-ipo-calendar', '/market-holidays', '/registrars', '/ncd', '/rights-issues',
  '/fpo-listings', '/ofs', '/tools/lot-calculator', '/tools/compare', '/affiliates',
];

// Pages that must ship real server-rendered data on first paint, not just
// chrome + "Loading..." (T-473 / #201 zero-SSR class). `marker` matches
// structural evidence of a real row — a table cell/link inside the page's
// list component — rather than a specific company name, since prod data
// changes over time.
const ZERO_SSR_ROUTES = [
  { route: '/history', marker: /<table[\s\S]*?<tbody[\s\S]*?<tr[\s\S]*?<\/tr>/i },
  // T-473 part 2 / #201: the sector filter used to fetch its option list
  // client-side only, so a no-JS visitor got a select permanently stuck in
  // "Loading sectors..." with aria-disabled="true". Marker proves the
  // control now ships already-resolved (never the stuck loading state) in
  // the first response.
  { route: '/dashboard', marker: /aria-label="Filter IPOs by sector"[^>]*aria-disabled="false"/i },
];

// Internal pages that MUST be gated (404) in production (GitHub #11).
const GATED_ROUTES = ['/components-test', '/test/live-updates'];

// #190 / T-464 — SEO-surface completeness helpers.
//
// The route inventory is the ROUTES array in
// web/tests/e2e/production-verification.spec.ts — a single already-maintained
// SSOT. It's a Playwright spec (.ts), so it's read as source text and its
// string-literal array extracted rather than duplicated here; duplicating the
// list is exactly the drift class this check exists to catch (the sitemap
// itself drifted from live routes the same way).
function extractRoutesSsot() {
  const specPath = join(REPO_ROOT, 'web', 'tests', 'e2e', 'production-verification.spec.ts');
  const src = readFileSync(specPath, 'utf8');
  const m = src.match(/const ROUTES: string\[\] = \[([\s\S]*?)\n\];/);
  if (!m) {
    throw new Error(
      'ROUTES SSOT not found in production-verification.spec.ts — extraction pattern drifted from the source'
    );
  }
  const routes = [];
  const re = /'([^']+)'/g;
  let mm;
  while ((mm = re.exec(m[1]))) routes.push(mm[1]);
  return routes;
}

// Assumes the site serves one Next.js MetadataRoute sitemap.xml — no
// <sitemapindex> / multi-file sitemap handling; a switch to a sitemap index
// would need this parser updated.
async function fetchSitemapPaths() {
  const res = await get('/sitemap.xml');
  const locs = [...(res.text || '').matchAll(/<loc>([^<]+)<\/loc>/g)].map((x) => x[1]);
  return locs.map((u) => {
    try {
      const p = new URL(u).pathname.replace(/\/$/, '');
      return p || '/';
    } catch {
      return u;
    }
  });
}

// Paginates the public IPO list API (max page size 100) to get every live
// IPO's slug — the "every live IPO slug" half of the sitemap-completeness
// check, independent of the sitemap itself. Round 2 (#363 review): a
// response with no `pagination` object used to be treated as "last page",
// silently degrading the check to whatever page(s) loaded first — now
// nextIpoSlugsPage() throws instead, so this check FAILs loud.
async function fetchAllIpoSlugs() {
  const slugs = [];
  for (let page = 1; page <= 10; page++) {
    const res = await get(`/api/ipos?limit=100&page=${page}`);
    const { slugs: pageSlugs, hasMore } = nextIpoSlugsPage(res.json);
    slugs.push(...pageSlugs);
    if (!hasMore) break;
  }
  return slugs;
}


// E1676: every Upcoming, Open and Closed(30 days) IPO must be linked in its hub's first HTML. The hub cache lives
// 300 s, so one miss is re-read once after 310 s (API rows and HTML both) before it counts.
const HUB_SEGMENTS = [['MAINBOARD', '/mainboard-ipos'], ['SME', '/sme-ipos']];
async function hubMissingForSegment(segment, route, todayIst) {
  const rows = [];
  for (const status of ['UPCOMING', 'OPEN', 'CLOSED']) {
    for (let page = 1; page <= 10; page++) {
      const res = await get(`/api/ipos?status=${status}&segment=${segment}&offeringType=IPO&limit=100&page=${page}`);
      if (res.status !== 200) throw new Error(`/api/ipos ${status} ${segment} page ${page} answered HTTP ${res.status}`);
      const data = Array.isArray(res.json?.data) ? res.json.data : [];
      rows.push(...data);
      if (data.length < 100) break;
    }
  }
  const hub = await get(route);
  if (hub.status !== 200) throw new Error(`${route} answered HTTP ${hub.status}`);
  return hubMissingRows(rows, hub.text, todayIst);
}
async function checkHubLiveCoverage() {
  const todayIst = istDayIso();
  for (const [segment, route] of HUB_SEGMENTS) {
    let missing;
    try {
      missing = await hubMissingForSegment(segment, route, todayIst);
      if (missing.length > 0) {
        await new Promise((r) => setTimeout(r, 310_000));
        missing = await hubMissingForSegment(segment, route, todayIst);
      }
    } catch (err) {
      record(`hub_live_coverage: ${route} links every Upcoming, Open and Closed(30d) IPO`, false, `UNVERIFIABLE: ${err.message}`);
      continue;
    }
    for (const r of missing) console.log(hubMissingLine(segment, r));
    record(`hub_live_coverage: ${route} links every Upcoming, Open and Closed(30d) IPO`, missing.length === 0,
      missing.length === 0 ? 'all linked' : `${missing.length} missing: ${missing.map((r) => r.slug).join(', ')}`);
  }
}

// rate_limit_ignores_forwarded_for: a caller must not escape a rate limit by writing X-Forwarded-For.
// 55 GETs to a route limited to 50 a minute per address, each with a different forwarded-for value and a
// unique URL (so the Cloudflare edge cache cannot answer). A real limit answers 429 from our limiter
// (body error 'rate_limit_exceeded', X-RateLimit-Limit 50), not from Cloudflare or nginx. No 429 means
// the key follows the caller-written header, or Redis is down and the limiter fails open: both FAIL.
async function checkRateLimitIgnoresForwardedFor() {
  const name = 'rate_limit_ignores_forwarded_for: rotating X-Forwarded-For does not escape /api/ipos/watchlist limit';
  // Behind an outbound proxy (cloud sessions) the egress address can change per connection, so one client
  // looks like many and the limit is never reached: the probe cannot tell, and says so instead of failing.
  if (process.env.HTTPS_PROXY || process.env.https_proxy) {
    record(name, false, 'UNVERIFIABLE: an outbound proxy is set (HTTPS_PROXY), so the egress address may change per request; run from the VPS cron or with the proxy unset');
    return;
  }
  let limited = 0;
  let errors = 0;
  const statuses = {};
  for (let i = 0; i < 55; i++) {
    try {
      const res = await fetch(`${BASE}/api/ipos/watchlist?slugs=zz-probe-${Date.now()}-${i}`, {
        headers: { 'X-Forwarded-For': `203.0.113.${(i % 250) + 1}` },
      });
      statuses[res.status] = (statuses[res.status] || 0) + 1;
      if (res.status === 429) {
        const body = await res.json().catch(() => null);
        if (body?.error === 'rate_limit_exceeded' && res.headers.get('x-ratelimit-limit') === '50') limited++;
      }
    } catch {
      errors++;
    }
  }
  const seen = Object.entries(statuses).map(([k, v]) => `${k}x${v}`).join(' ') || 'none';
  const answered = (statuses[200] || 0) + (statuses[429] || 0);
  if (limited > 0) {
    record(name, true, `${limited} of 55 requests limited by the app limiter (statuses: ${seen})`);
  } else if (errors > 5 || answered < 40) {
    // Most answers were neither 200 nor 429 (network error, 403, 5xx): the probe could not run, so it says so.
    record(name, false, `UNVERIFIABLE: only ${answered} of 55 answered 200 or 429 (statuses: ${seen}, network errors: ${errors})`);
  } else {
    record(name, false, `no request was limited (statuses: ${seen}): the limit follows the forwarded-for header, or Redis is down and the limiter fails open`);
  }
}

async function run() {
  console.log(`\n=== IPODhan production audit — ${BASE} ===\n`);

  // 1. Public routes render 200
  for (const r of PUBLIC_ROUTES) {
    const { status } = await get(r);
    record(`route ${r} renders`, status === 200, `HTTP ${status}`);
  }

  // 1b. Zero-SSR class detection (T-473 / #201): a page shipping ONLY chrome +
  // "Loading..." in its server-rendered HTML is a substance-plausibility
  // violation, not a shape one — the route renders 200 (check 1 above passes)
  // while carrying no real data until client-side hydration fetches it. This
  // is the check that would have caught /history before its SSR fix landed;
  // extend ZERO_SSR_ROUTES when another page gets the same server-service
  // wiring (mainboard-performance-service.ts pattern).
  for (const { route, marker } of ZERO_SSR_ROUTES) {
    const { text } = await get(route);
    const hasRealContent = marker.test(text || '');
    const isChromeOnly = /<div[^>]*>\s*Loading\.\.\.\s*<\/div>/i.test(text || '');
    record(
      `${route} server-renders real data (not chrome-only)`,
      hasRealContent && !isChromeOnly,
      hasRealContent ? 'real content marker found' : `no match for ${marker} — chrome-only=${isChromeOnly}`
    );
  }

  // 1c. First-HTML class (A30 /history, A37 the other list pages): a page that sends a skeleton
  // fallback first and its real content later in a hidden chunk shows crawlers placeholders.
  for (const route of FIRST_HTML_ROUTES) {
    const { text } = await get(route);
    const hit = firstHtmlPendingHit(text);
    record(`first_html: ${route} ships content, not a skeleton`, hit === null, hit || 'no pending boundary');
    const canon = canonicalHit(text, route);
    record(`self_canonical: ${route} names itself as canonical`, canon === null, canon || 'canonical is its own URL');
  }
  // 1d. A43: the home page's structured data is a real script tag in the first HTML.
  {
    const { text } = await get('/');
    const ld = jsonLdHit(text);
    record('json_ld_in_html: / has a parseable ld+json script in the first HTML', ld === null, ld || 'ld+json present');
  }

  // 1e. E1676: hub live coverage (needs the sectioned hub of PR 1671 on the served build).
  await checkHubLiveCoverage();
  await checkRateLimitIgnoresForwardedFor();

  // 2. Internal test pages are gated (#11)
  for (const r of GATED_ROUTES) {
    const { status } = await get(r);
    record(`internal page ${r} gated`, status === 404, `HTTP ${status} (want 404)`);
  }

  // 3. Health endpoints agree and are healthy (#10)
  const health = await get('/api/health');
  record('/api/health DB healthy', health.json?.services?.database === 'healthy',
    `db=${health.json?.services?.database}, err=${health.json?.details?.database?.error || 'none'}`);

  // 4. OPEN IPO count is domain-plausible (#4)
  const open = await get('/api/ipos?status=OPEN&limit=100');
  const openCount = open.json?.meta?.total ?? open.json?.data?.length ?? -1;
  record('OPEN IPO count plausible (<= 15)', openCount >= 0 && openCount <= 15,
    `${openCount} open`);

  // 5. No OPEN IPO has a close date in the past (#4)
  const today = istDayIso();
  const staleOpen = (open.json?.data || []).filter(i => i.closeDate && i.closeDate < today);
  record('no OPEN IPO past its close date', staleOpen.length === 0,
    staleOpen.length ? `${staleOpen.length} stale (e.g. ${staleOpen[0].slug})` : 'none');

  // 5b. OPEN IPOs expose live subscription on the list API (#89 / T-261).
  {
    const openIpos = open.json?.data || [];
    if (openIpos.length === 0) {
      record('OPEN IPOs expose live subscription', true, 'no open IPOs right now — nothing to check');
    } else {
      const withSub = openIpos.filter(i => i.subscriptionTotal !== null && i.subscriptionTotal !== undefined);
      const pct = n => Math.round((n / openIpos.length) * 100);
      const missSub = openIpos.filter(i => i.subscriptionTotal === null || i.subscriptionTotal === undefined).map(i => i.slug);
      record('OPEN IPO subscription coverage >= 80%', pct(withSub.length) >= 80,
        `${withSub.length}/${openIpos.length} (${pct(withSub.length)}%)` + (missSub.length ? ` — missing: ${missSub.join(', ')}` : ''));
    }
  }

  // 5c. no_public_gmp (OD-172, SEBI PR No. 76/2026, F-247): no page, API response or
  // retired GMP route publishes a grey market premium. Names each surface that still does.
  {
    const slug = (open.json?.data || [])[0]?.slug;
    // Read surfaces that serve stored LISTED rows (history, calendars, trackers) carry the
    // retired ipos GMP columns if a read ever selects the full row again (review C1/C2).
    const surfaces = ['/', '/mainboard-ipo-listings', '/sme-ipo-listings', '/tools/compare',
      '/history', '/mainboard-ipo-calendar', '/sme-ipo-calendar',
      '/mainboard-ipo-performance-tracker', '/sme-ipo-performance-tracker',
      '/api/ipos?limit=100', '/api/ipos/listings', '/api/ipos/history', '/api/calendar',
      '/api/calendar/mainboard', '/api/calendar/sme',
      ...(slug ? [`/ipos/${slug}`, `/api/ipos/${slug}`, `/api/ipos/${slug}/score`, `/api/ipos/${slug}/rating`] : [])];
    const hits = [];
    for (const s of surfaces) {
      const { status, text } = await get(s);
      if (status !== 200) { hits.push(`${s} HTTP ${status} (not scanned)`); continue; }
      const m = noPublicGmpHit(text || '');
      if (m) hits.push(`${s}: "${m}"`);
    }
    for (const gone of ['/api/gmp/history/1', `/api/ipos/${slug || 'x'}/gmp/latest`]) {
      const { status } = await get(gone);
      if (status !== 410) hits.push(`${gone} HTTP ${status} (want 410)`);
    }
    record('no_public_gmp: no GMP on pages, APIs or retired routes', hits.length === 0,
      hits.length ? hits.join('; ') : `${surfaces.length} surfaces clean, retired routes 410`);
  }

  // 6. No seed/dummy company names visible (#5)
  const listings = await get('/api/ipos/listings');
  const ipoList = await get('/api/ipos?limit=100');
  const haystack = (listings.text || '') + (ipoList.text || '');
  const found = SEED_NAMES.filter(n => haystack.includes(n));
  record('no seed/dummy companies in API', found.length === 0,
    found.length ? `found: ${found.join(', ')}` : 'none');

  // 6b. No FABRICATION FINGERPRINTS on any list endpoint (T-297 gap G1).
  // Shape-based, not exact-match — see FABRICATION_PATTERNS above for the two
  // incidents (T-264 P1-1, T-272 P1-2) this closes.
  for (const ep of FABRICATION_ENDPOINTS) {
    const res = await get(ep);
    if (res.status !== 200) {
      record(`fabrication scan ${ep}`, false, `HTTP ${res.status} — endpoint unreachable, scan did not run`);
      continue;
    }
    const hits = [];
    for (const { label, re } of FABRICATION_PATTERNS) {
      const m = (res.text || '').match(re);
      if (m) hits.push(`${label}: "${m[0]}"`);
    }
    record(`no fabricated/placeholder data on ${ep}`, hits.length === 0,
      hits.length ? hits.join('; ') : 'clean');
  }

  // 6c. Cache-poisoning bisect (T-463 / issue #189, g_cache_poison_bisect).
  // A poisoned cache entry can sit exactly at a page's default `limit` param
  // (limit=20 once served 240 stale rows with blank issuePrice for 19h) while
  // limit=19 and limit=21 both returned the correct 243-row set — probing
  // only the default misses it. Probe /api/ipos/history at N-1/N/N+1 around
  // its default limit=20 and assert equal totals, equal leading ids, and an
  // issuePrice null-rate within 10pp across all three.
  {
    const DEFAULT_LIMIT = 20;
    const sample = async (limit) => {
      const res = await get(`/api/ipos/history?limit=${limit}`);
      return buildSample(limit, res.status, res.json, res.text);
    };
    const [below, at, above] = await Promise.all([
      sample(DEFAULT_LIMIT - 1),
      sample(DEFAULT_LIMIT),
      sample(DEFAULT_LIMIT + 1),
    ]);
    if (!below.httpOk || !at.httpOk || !above.httpOk) {
      const bad = [below, at, above].filter((s) => !s.httpOk)
        .map((s) => `limit=${s.n} status=${s.status} body="${s.bodySnippet}"`)
        .join('; ');
      record('cache-poison bisect /api/ipos/history', false,
        `non-200 or non-JSON-array body on one of N-1/N/N+1: ${bad}`);
    } else {
      const violation = bisectDefaultParameter(below, at, above);
      record('cache-poison bisect /api/ipos/history (N-1/N/N+1 agree)', violation === null,
        violation || `N-1=${below.total} N=${at.total} N+1=${above.total}, null-rates within tolerance`);
    }
  }

  // 6d. Recently listed IPOs carry a listing price (A38). The listing-price source answered
  // zero rows for 12 weeks in 2026 and only an unread log line said so.
  {
    const rows = [];
    let failed = null;
    for (let page = 1; page <= 3; page++) {
      const res = await get(`/api/ipos/history?limit=100&page=${page}`);
      if (res.status !== 200 || !Array.isArray(res.json?.data)) {
        failed = `page ${page}: HTTP ${res.status}`;
        break;
      }
      rows.push(...res.json.data);
      if (!res.json?.pagination?.hasMore) break;
    }
    // The history list holds LISTED rows only. An IPO whose listing date has passed but which
    // has no listing price stays CLOSED (OD-190), so it is read from the CLOSED list too;
    // those rows carry no listing price by definition and count as blank once past the grace days.
    let closedRows = [];
    let closedCut = false;
    for (let page = 1; !failed && page <= CLOSED_LIST_MAX_PAGES; page++) {
      const closed = await get(`/api/ipos?limit=100&status=CLOSED&sortBy=listingDate&sortOrder=desc&page=${page}`);
      if (closed.status !== 200 || !Array.isArray(closed.json?.data)) {
        failed = `CLOSED list page ${page}: HTTP ${closed.status}`;
        break;
      }
      closedRows.push(...closed.json.data);
      if (!closed.json?.pagination?.hasMore) break;
      if (page === CLOSED_LIST_MAX_PAGES) closedCut = true;
    }
    if (failed) {
      record('recently listed IPOs carry a listing price', false, `IPO lists unreadable (${failed})`);
    } else {
      const verdict = listingPriceCoverage(withStrandedClosedRows(rows, closedRows), new Date());
      const cut = closedCut ? ` (CLOSED list read to ${CLOSED_LIST_MAX_PAGES * 100} rows only; more exist)` : '';
      record('recently listed IPOs carry a listing price', verdict.pass, verdict.detail + cut);
    }
  }

  // 7. Admin-gated checks (only if token provided)
  if (ADMIN_TOKEN) {
    const status = await get('/api/admin/scraper/status', { admin: true });
    const health = status.json?.health;
    record('scraper health not CRITICAL', health && health !== 'CRITICAL', `health=${health}`);

    const sources = ['nse', 'bse'];
    for (const s of sources) {
      const recs = status.json?.[s]?.recordsProcessed24h ?? 0;
      // Informational: records can legitimately be 0 if no IPOs are active.
      record(`scraper ${s} reachable`, !!status.json?.[s]?.lastRun,
        `recordsProcessed24h=${recs}, lastRun=${status.json?.[s]?.lastRun || 'never'}`);
    }

    const pipeline = await get('/api/admin/metrics/data-pipeline', { admin: true });
    const completeness = pipeline.json?.data?.dataQuality?.fieldCompleteness;
    record('data-pipeline metrics reachable', pipeline.status === 200, `fieldCompleteness=${completeness}`);

    // T-309 (T-305 round-6 P3): fieldCompleteness used to be logged with no
    // threshold at all — a value like "0.7%" passed silently because this
    // check only asserted the endpoint was reachable, never that the number
    // itself was sane. Report-only (does not affect exit code): the metric's
    // exact semantics (which denominator it uses) are owned by
    // web/app/api/admin/metrics/data-pipeline/route.ts, out of this task's
    // scope (T-310 territory) — so a low reading is surfaced for a human to
    // investigate rather than silently swallowed OR turned into a hard
    // audit failure this task cannot fully validate against prod.
    const FIELD_COMPLETENESS_WARN_THRESHOLD = 50; // percent
    const completenessNum = typeof completeness === 'string' ? parseFloat(completeness) : NaN;
    if (Number.isFinite(completenessNum) && completenessNum < FIELD_COMPLETENESS_WARN_THRESHOLD) {
      console.log(`[WARN] fieldCompleteness=${completeness} is below the ${FIELD_COMPLETENESS_WARN_THRESHOLD}% documented threshold — investigate, does not fail this audit`);
    }
  } else {
    console.log('[SKIP] admin checks — set ADMIN_API_TOKEN to enable');
  }

  // 8. SEO-surface completeness (#190, T-464). Three sub-checks — a surface
  // gap only exists in the RELATIONSHIP between the route inventory, the
  // sitemap and the rendered head, never visible from any one signal alone.
  {
    const ssotRoutes = extractRoutesSsot().filter((r) => !r.startsWith('/ipos/'));
    const sitemapPaths = await fetchSitemapPaths();

    // 8a. every live 200 (ROUTES SSOT + every live IPO slug) is in the sitemap.
    const live200Routes = [];
    for (const r of ssotRoutes) {
      const { status } = await get(r);
      if (status === 200) live200Routes.push(r);
    }
    const ipoSlugs = await fetchAllIpoSlugs();
    const ipoRoutes = ipoSlugs.map((s) => `/ipos/${s}`);
    const sitemapCheck = checkSitemapCompleteness([...live200Routes, ...ipoRoutes], sitemapPaths);
    record(
      'g_seo_surface: sitemap completeness (ROUTES SSOT + live IPO slugs)',
      sitemapCheck.pass,
      sitemapCheck.pass
        ? `${live200Routes.length + ipoRoutes.length} live routes, all present in sitemap`
        : `${sitemapCheck.missing.length} missing: ${sitemapCheck.missing.slice(0, 10).join(', ')}`
    );

    // 8b. no two /ipos/* sitemap entries resolve to the same company (T-291 P2-2).
    const sitemapIpoSlugs = sitemapPaths
      .filter((p) => p.startsWith('/ipos/'))
      .map((p) => p.slice('/ipos/'.length));
    const dupCheck = checkDuplicateSlugs(sitemapIpoSlugs);
    record(
      'g_seo_surface: no duplicate IPO slug groups in sitemap',
      dupCheck.pass,
      dupCheck.pass
        ? `${sitemapIpoSlugs.length} IPO slugs in sitemap, no duplicates`
        : dupCheck.duplicateGroups.map((g) => `${g.base}: ${g.slugs.join(' vs ')}`).join('; ')
    );

    // 8c. no two page TYPES share a <title>, and none equals the homepage title
    // (T-264 P3-5 / T-272 P2-3).
    const TITLE_ROUTES = {
      home: '/',
      mainboardListings: '/mainboard-ipo-listings',
      smeListings: '/sme-ipo-listings',
    };
    const titlesByType = {};
    for (const [type, route] of Object.entries(TITLE_ROUTES)) {
      const res = await get(route);
      const m = (res.text || '').match(/<title>([^<]*)<\/title>/i);
      titlesByType[type] = m ? m[1] : '';
    }
    const titleCheck = checkTitleCollisions(titlesByType, titlesByType.home);
    record(
      'g_seo_surface: no page-type <title> collisions',
      titleCheck.pass,
      titleCheck.pass
        ? `${Object.keys(TITLE_ROUTES).length} page types checked, all titles distinct`
        : titleCheck.collisions.map((c) => `${c.type} vs ${c.otherType}: "${c.title}"`).join('; ')
    );
  }

  // Summary
  const failed = results.filter(r => !r.pass);
  console.log(`\n=== ${results.length - failed.length}/${results.length} passed, ${failed.length} failed ===`);
  if (failed.length) {
    console.log('\nFailures:');
    for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);
    process.exit(1);
  }
  process.exit(0);
}

run().catch(err => {
  console.error('audit-prod crashed:', err.message);
  process.exit(2);
});
