// Pure HTML parsers for ipowatch.in — the T-472 non-ingested oracle for
// a_b_live_conflict (scripts/audit-detection-floor.mjs). ipowatch.in is not a
// scraper source (scraper/src/scrapers only reads NSE/BSE/Moneycontrol/
// Chittorgarh/InvestorGain — see field-priority-matrix.ts), so comparing our
// published fields against it is a genuine independent check — unlike the
// Chittorgarh oracle a_b_live_conflict used before T-472, which the scraper
// itself ingests and therefore proves nothing about a scraper defect.
//
// Every function here is PURE (string in, data out, no fetch/fs/clock) so it
// is unit-testable against a real captured fixture without a network call —
// same convention as scripts/lib/detection-floor-checks.mjs.

function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/g, ' ')
    .replace(/&#8211;/g, '-')
    .replace(/&amp;/g, '&')
    .trim();
}

function toNumber(raw) {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).replace(/,/g, '').trim();
  if (cleaned === '') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

// The IPO index is ipowatch's own sitemap: its list page shows upcoming IPOs only and renders the rest in the
// browser, while the sitemaps name every IPO page, open ones included.
function sitemapLocs(xml) {
  return [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]);
}

/** https://ipowatch.in/sitemap.xml -> the URLs of the IPO sitemaps. */
export function parseIpowatchSitemapIndex(xml) {
  return sitemapLocs(xml).filter((u) => /\/ipo-sitemap\d*\.xml$/.test(u));
}

/** One IPO sitemap -> {companyName, detailUrl}; the name is the URL slug ("x-and-y" reads as "x & y"). */
export function parseIpowatchIpoSitemap(xml) {
  const out = [];
  for (const detailUrl of sitemapLocs(xml)) {
    const m = /\/([a-z0-9-]+)-ipo-details\/?$/.exec(detailUrl);
    if (m) out.push({ companyName: m[1].replace(/-and-/g, ' & ').replace(/-/g, ' '), detailUrl });
  }
  return out;
}

// "₹84.00" or "₹104 Per Share" (fixed price) -> min=max.
// "₹100.00 - ₹106.00" or "₹71 to ₹75" (book-built) -> min, max.
// "TBA" or "₹[.]" (not priced yet) -> null, null.
export function parsePriceBand(raw) {
  if (!raw || /\[\.\]/.test(raw)) return { min: null, max: null };
  const rangeM = raw.match(/₹\s*([\d,]+(?:\.\d+)?)\s*(?:to|-|–)\s*₹\s*([\d,]+(?:\.\d+)?)/i);
  if (rangeM) return { min: toNumber(rangeM[1]), max: toNumber(rangeM[2]) };
  const singleM = raw.match(/₹\s*([\d,]+(?:\.\d+)?)/);
  if (singleM) {
    const v = toNumber(singleM[1]);
    return { min: v, max: v };
  }
  return { min: null, max: null };
}

// "Approx 47.47 Cr 56,51,200 Equity Shares" -> 474700000 rupees. Zero or unstated -> null.
export function parseRupeeAmount(raw) {
  if (!raw || /\[\.\]/.test(raw)) return null;
  const m = raw.match(/([\d,]+(?:\.\d+)?)\s*(Cr(?:ore)?s?|Lakhs?)\b/i);
  if (!m) return null;
  const value = toNumber(m[1]);
  if (!value) return null;
  return Math.round(value * (/^cr/i.test(m[2]) ? 1_00_00_000 : 1_00_000));
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// "22 Dec 2026" -> UTC midnight for that calendar day, built from the Y/M/D parts. `new Date(raw)` on such a
// string is LOCAL-TIME parsing, so an IST box would read back the previous day.
export function parseIpowatchDate(raw) {
  const m = String(raw ?? '').match(/(\d{1,2})\s+([A-Za-z]{3,})\s+(\d{4})/);
  if (!m) return null;
  const month = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
  if (month === -1) return null;
  return new Date(Date.UTC(Number(m[3]), month, Number(m[1]))).toISOString();
}

// {first cell: remaining cells} for the table that has a row labelled `marker`; null when no table does.
function tableByRow(html, marker) {
  for (const [table] of String(html).matchAll(/<table[\s\S]*?<\/table>/g)) {
    const rows = new Map();
    for (const [row] of table.matchAll(/<tr[\s\S]*?<\/tr>/g)) {
      const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)]
        .map((c) => decodeEntities(c[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')));
      if (cells.length > 1) rows.set(cells[0], cells.slice(1));
    }
    if (rows.has(marker)) return rows;
  }
  return null;
}

/**
 * Parses one ipowatch.in IPO detail page (e.g. https://ipowatch.in/<slug>-ipo/)
 * into the six fields the a_b_live_conflict check compares.
 *
 * Returns null when the key-facts block itself is missing — a structural
 * failure (wrong page, site redesign, 404 rendered as 200) that the caller
 * MUST treat as UNVERIFIABLE for this company, never as "fields absent, skip".
 *
 * Lot size lives in an FAQ answer, not the key-facts table, and ipowatch's
 * "related IPOs" sidebar widget duplicates OTHER companies' FAQ text earlier
 * in the same HTML document (verified against the captured Infrax Renewable
 * fixture: a "Q-Line Biotech" lot-size answer appears BEFORE the key-facts
 * block, the page's own answer AFTER it) — so lot size is read from the
 * first "minimum bid is N Shares" match AT OR AFTER the key-facts block, not
 * the first match in the whole document.
 */
// Pure coverage-floor predicate (T-472 round 2). A template change upstream
// could silently shrink the oracle compare to near-nothing (every matched
// page fails to parse, or nothing matches at all despite live IPOs existing)
// while the check keeps reporting PASS — exactly the silent-pass class this
// audit exists to prevent. Returns a WARN string, or null when coverage is
// healthy.
export function computeOracleCoverageWarning({ liveCount, matched, unparseable }, threshold = 0.5) {
  if (liveCount > 0 && matched === 0) {
    return `oracle coverage degraded (0 of ${liveCount} live IPOs matched the ipowatch index — name-matching or the sitemap shape may have changed)`;
  }
  if (matched > 0 && unparseable / matched > threshold) {
    return `oracle coverage degraded (${unparseable} unparseable of ${matched} matched — detail-page template likely changed)`;
  }
  return null;
}

/**
 * Parses one ipowatch.in IPO page into the six fields the a_b_live_conflict checks compare.
 *
 * Returns null when the key-facts table is missing (wrong page, redesign, 404 rendered as 200): the caller MUST
 * treat that as unreadable, never as "fields absent". `lotSize` is the MINIMUM APPLICATION in shares (the
 * "Retail (Min)" row: 2 lots on SME), not the printed exchange lot; the lot checks divide it by segment.
 */
export function parseIpowatchDetail(html) {
  const facts = tableByRow(html, 'IPO Date');
  if (!facts) return null;
  const value = (label) => facts.get(label)?.[0] ?? null;
  const [openRaw, closeRaw] = String(value('IPO Date') ?? '').split(/\s+to\s+/i);
  const { min: priceRangeMin, max: priceRangeMax } = parsePriceBand(value('Price Band'));
  const retailMin = 'Individual investors (Retail) (Min)';
  const minimum = tableByRow(html, retailMin)?.get(retailMin);
  return {
    openDate: parseIpowatchDate(openRaw),
    closeDate: parseIpowatchDate(closeRaw),
    priceRangeMin,
    priceRangeMax,
    lotSize: minimum ? toNumber(minimum[1]) : null,
    issueSize: parseRupeeAmount(value('Total Issue Size')),
  };
}
