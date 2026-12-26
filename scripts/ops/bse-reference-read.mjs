#!/usr/bin/env node
// READ-ONLY second reference (tracker row B20b, OD-187): compares the site's open date, close date, price band and lot
// size with what BSE itself says for the same IPO_NO (GetMkt_ISSUE_BBS_IPO), for every IPO that carries a stored
// bse_ipo_no. Writes nothing. Chittorgarh report 82 stays the other reference (scripts/audit-reference-diff.mjs).
//
//   node scripts/ops/bse-reference-read.mjs [--base https://ipodhan.com] [--window-days 120] [--max 200] [--pace-ms 1000]
//
// Output lines: COVERAGE, DIFFER <slug> <field> site=<v> bse=<v>, NOTES <slug> (BSE's wording on a differing record), NAMEDIFF <slug> site=<name> bse=<name> (counts as a difference), UNREADABLE, UNCOVERED, EXTENDED, INFO, and last
// BSEREF_VERDICT=OK | DIFFER n=<k> | UNMEASURED cause=<text> (exit 0, 3, 4). A BSE refusal or format change must read
// as UNMEASURED, never as agreement. Node builtins only: the self-hosted runner has no gh, jq, python or tsx.
import { pathToFileURL } from 'node:url';

const BSE_DETAIL = 'https://api.bseindia.com/BseIndiaAPI/api/GetMkt_ISSUE_BBS_IPO/w?IPO_NO=';
// The scraper's header set (scraper/src/scrapers/bse-api-scraper.ts). BSE's CDN refuses curl but serves Node fetch (F-140).
const BSE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Origin: 'https://www.bseindia.com',
  Referer: 'https://www.bseindia.com/',
  Accept: 'application/json',
};
export const FIELDS = ['openDate', 'closeDate', 'priceRangeMin', 'priceRangeMax', 'lotSize'];
const MONTHS = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };

/** 'DD Mon YYYY' to 'YYYY-MM-DD', or null. */
function toIso(day, mon, year) {
  const m = MONTHS[String(mon).toLowerCase().slice(0, 3)];
  return m ? `${year}-${m}-${String(day).padStart(2, '0')}` : null;
}

/**
 * Issue_Period is '04 Dec 2026 to 08 Dec 2026', and for an extended issue
 * '29 Oct 2026 to 05 Nov 2026|Issue is extended from 02nd November 2026 to 05th November 2026.'
 * The part before the first '|' is the current period; text after it marks the row as extended.
 */
export function parseIssuePeriod(value) {
  if (typeof value !== 'string') return null;
  const [period, ...rest] = value.split('|');
  const m = /^\s*(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})\s+to\s+(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})\s*$/.exec(period);
  if (!m) return null;
  const open = toIso(m[1], m[2], m[3]);
  const close = toIso(m[4], m[5], m[6]);
  if (!open || !close || close < open) return null;
  return { open, close, extended: rest.join('|').trim() !== '' };
}

/** '450.00-473.00' to {min, max}; a single number is both ends; blank or garbage is null. */
export function parsePriceBand(value) {
  if (typeof value !== 'string') return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:-\s*(\d+(?:\.\d+)?))?\s*$/.exec(value);
  if (!m) return null;
  const min = Number(m[1]);
  const max = m[2] === undefined ? min : Number(m[2]);
  if (!(min > 0) || !(max >= min)) return null;
  return { min, max };
}

function parseLot(value) {
  if (typeof value !== 'string' || !/^\s*\d+\s*$/.test(value)) return null;
  const n = Number(value);
  return n > 0 ? n : null;
}

/** Port of normalizeCompanyNameForMatching + compactCompanyNameKey (packages/shared/src/utils/company-name-normalizer.ts), which a plain node script cannot import. Keep in lock-step; the test pins real pairs. */
function normalizeCompanyNameForMatching(companyName) {
  if (!companyName) return '';

  return companyName
    .toLowerCase()
    .trim()
    .replace(/(\bltd\.?|\blimited)\s+[a-z]{1,2}$/i, '$1')
    .replace(/\s+(o|p|lt|ct)$/i, '')
    .replace(/\./g, ' ')
    .replace(/&/g, ' and ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim()
    .replace(/[()]/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+ipo$/i, '')
    .replace(/\s+fpo$/i, '')
    .replace(
      /\b(?:private\s+limited|pvt\.?\s+ltd\.?|limited|ltd|private|pvt|incorporated|inc|corporation|corp|company|co|llc|llp|plc)\b/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?<!of)(?<!for)\s+(india|indian)$/i, '')
    .trim();
}

export function nameKey(value) {
  return typeof value === 'string' ? normalizeCompanyNameForMatching(value).replace(/\s+/g, '') : '';
}

const day = (v) => (v == null ? null : String(v).slice(0, 10));
const num = (v) => (v == null || v === '' ? null : Number(v));

/**
 * Compare one site row with one BSE detail row. Returns {diffs, skipped, extended, modification}.
 * A field BSE leaves blank or unparseable is skipped for that field (counted), never a difference.
 */
export function compareBseToSite(site, bse) {
  const diffs = [];
  const skipped = [];
  const period = parseIssuePeriod(bse?.Issue_Period);
  const band = parsePriceBand(bse?.Price_Band);
  const lot = parseLot(bse?.Market_Lot);
  const expected = {
    openDate: period?.open ?? null,
    closeDate: period?.close ?? null,
    priceRangeMin: band?.min ?? null,
    priceRangeMax: band?.max ?? null,
    lotSize: lot,
  };
  const actual = {
    openDate: day(site.openDate),
    closeDate: day(site.closeDate),
    priceRangeMin: num(site.priceRangeMin),
    priceRangeMax: num(site.priceRangeMax),
    lotSize: num(site.lotSize),
  };
  for (const field of FIELDS) {
    if (expected[field] === null) { skipped.push(field); continue; }
    if (actual[field] !== expected[field]) diffs.push({ field, site: actual[field], bse: expected[field] });
  }
  // A number bound to the wrong row (OD-210 guard): the names must agree by compact key. A blank name on either side is not a difference.
  const siteName = nameKey(site.companyName ?? site.name);
  const bseName = nameKey(bse?.ScripName);
  const nameDiff = siteName && bseName && siteName !== bseName ? { site: site.companyName ?? site.name, bse: bse.ScripName } : null;
  const modification = typeof bse?.Post_Issue_Modification === 'string' ? bse.Post_Issue_Modification.trim() : '';
  return { diffs, skipped, extended: period?.extended === true, modification, nameDiff };
}

/**
 * Verdict. UNMEASURED when nothing could be read, most reads failed, or skipped fields show BSE's format changed
 * (over 20 percent of all field slots, or one field skipped on over half of the read rows).
 */
export function judge({ siteReadable, withNo, read, unreadable, skippedByField, diffCount }) {
  if (!siteReadable) return { verdict: 'UNMEASURED', cause: 'the site list was unreadable' };
  if (withNo === 0) return { verdict: 'UNMEASURED', cause: 'no row in the window carries a bse_ipo_no' };
  if (read === 0) return { verdict: 'UNMEASURED', cause: `BSE answered none of ${withNo} rows (unreadable ${unreadable})` };
  if (unreadable * 2 > withNo) return { verdict: 'UNMEASURED', cause: `BSE was unreadable for ${unreadable} of ${withNo} rows` };
  const slots = read * FIELDS.length;
  const skippedTotal = FIELDS.reduce((n, f) => n + (skippedByField[f] ?? 0), 0);
  if (skippedTotal * 5 > slots) return { verdict: 'UNMEASURED', cause: `${skippedTotal} of ${slots} fields were blank or unparseable on BSE (format change?)` };
  for (const f of FIELDS) {
    if ((skippedByField[f] ?? 0) * 2 > read) return { verdict: 'UNMEASURED', cause: `field ${f} was blank or unparseable on ${skippedByField[f]} of ${read} BSE rows (format change?)` };
  }
  return diffCount > 0 ? { verdict: 'DIFFER', cause: `${diffCount} differences` } : { verdict: 'OK', cause: '' };
}

const NOTE_FIELDS = ['Notes', 'Remarks', 'Public_Notices'];
const NOTE_CAP = 4000;

/** BSE's own wording on a record (a postponement is announced there). JSON-quoted so BSE text stays on one log line. */
export function noteLines(slug, ipoNo, bse) {
  const lines = [];
  for (const field of NOTE_FIELDS) {
    const text = typeof bse?.[field] === 'string' ? bse[field].replace(/\s+/g, ' ').trim() : '';
    if (!text) continue;
    const cut = text.length > NOTE_CAP ? ` (cut, ${text.length} characters)` : '';
    lines.push(`NOTES ${slug} ipo_no=${ipoNo} ${field}=${JSON.stringify(text.slice(0, NOTE_CAP))}${cut}`);
  }
  return lines.length > 0 ? lines : [`NOTES ${slug} ipo_no=${ipoNo} Notes, Remarks and Public_Notices are all blank`];
}

/** A BSE answer is usable only as JSON with an IPONO_0 array whose first row is an object. */
export function parseBseBody(text) {
  let body;
  try { body = JSON.parse(text); } catch { return { ok: false, cause: 'body is not JSON (refusal page?)' }; }
  const rows = body?.IPONO_0;
  if (!Array.isArray(rows) || rows.length === 0 || typeof rows[0] !== 'object' || rows[0] === null) {
    return { ok: false, cause: 'no IPONO_0 row in the answer' };
  }
  return { ok: true, row: rows[0] };
}

export function istDate(nowMs) {
  return new Date(nowMs + 19800 * 1000).toISOString().slice(0, 10);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : dflt; };

async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

async function fetchSiteRows(base, cutoff) {
  const rows = [];
  for (let page = 1; page <= 100; page++) {
    const body = await getJson(`${base}/api/ipos?limit=100&page=${page}&sortBy=openDate&sortOrder=desc`);
    await sleep(350);
    const data = body.data ?? [];
    rows.push(...data);
    const last = day(data[data.length - 1]?.openDate);
    if (!body.pagination?.hasMore || (last && last < cutoff)) return rows;
  }
  throw new Error('site list: no end of data after 100 pages');
}

async function readBse(ipoNo) {
  let cause = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(BSE_DETAIL + encodeURIComponent(ipoNo), { headers: BSE_HEADERS, signal: AbortSignal.timeout(20000) });
      const text = await res.text();
      if (res.status !== 200) cause = `HTTP ${res.status}`;
      else {
        const parsed = parseBseBody(text);
        if (parsed.ok) return parsed;
        cause = parsed.cause;
      }
    } catch (err) {
      cause = `${err.name}: ${err.message}${err.cause ? ` (${err.cause.code ?? err.cause.message})` : ''}`;
    }
    await sleep(2000);
  }
  return { ok: false, cause };
}

async function main() {
  const base = arg('base', 'https://ipodhan.com').replace(/\/$/, '');
  const windowDays = Number(arg('window-days', '120'));
  const max = Number(arg('max', '200'));
  const pace = Number(arg('pace-ms', '1000'));
  const cutoff = istDate(Date.now() - windowDays * 86_400_000);
  let rows;
  try { rows = await fetchSiteRows(base, cutoff); } catch (err) {
    console.log(`BSEREF_VERDICT=UNMEASURED cause=site list unreadable: ${err.message}`);
    process.exit(4);
  }
  const inWindow = rows.filter((r) => day(r.openDate) && day(r.openDate) >= cutoff);
  const covered = inWindow.filter((r) => r.bseIpoNo).sort((a, b) => String(day(b.openDate)).localeCompare(String(day(a.openDate)))).slice(0, max);
  const uncovered = inWindow.filter((r) => !r.bseIpoNo);
  let read = 0, unreadable = 0, extended = 0, differCount = 0;
  const skippedByField = {};
  for (const site of covered) {
    const res = await readBse(site.bseIpoNo);
    await sleep(pace);
    if (!res.ok) { unreadable++; console.log(`UNREADABLE ${site.slug} ipo_no=${site.bseIpoNo} cause=${res.cause}`); continue; }
    read++;
    const cmp = compareBseToSite(site, res.row);
    if (cmp.extended) { extended++; console.log(`EXTENDED ${site.slug} ipo_no=${site.bseIpoNo} site_close=${day(site.closeDate)}`); }
    if (cmp.modification) console.log(`INFO ${site.slug} Post_Issue_Modification=${cmp.modification.slice(0, 200)}`);
    for (const f of cmp.skipped) skippedByField[f] = (skippedByField[f] ?? 0) + 1;
    if (cmp.nameDiff) { differCount++; console.log(`NAMEDIFF ${site.slug} site=${JSON.stringify(cmp.nameDiff.site)} bse=${JSON.stringify(cmp.nameDiff.bse)}`); }
    for (const d of cmp.diffs) { differCount++; console.log(`DIFFER ${site.slug} ${d.field} site=${d.site} bse=${d.bse}`); }
    if (cmp.nameDiff || cmp.diffs.length > 0) for (const line of noteLines(site.slug, site.bseIpoNo, res.row)) console.log(line);
  }
  for (const r of uncovered) console.log(`UNCOVERED ${r.slug} segment=${r.segment} status=${r.status}`);
  const skippedTotal = FIELDS.reduce((n, f) => n + (skippedByField[f] ?? 0), 0);
  console.log(`COVERAGE site_rows=${rows.length} in_window=${inWindow.length} with_bse_ipo_no=${inWindow.length - uncovered.length} uncovered=${uncovered.length} read=${read} unreadable=${unreadable} extended=${extended} fields_compared=${read * FIELDS.length - skippedTotal} fields_skipped=${skippedTotal} window_from=${cutoff}`);
  const out = judge({ siteReadable: true, withNo: covered.length, read, unreadable, skippedByField, diffCount: differCount });
  if (out.verdict === 'OK') { console.log('BSEREF_VERDICT=OK'); process.exit(0); }
  if (out.verdict === 'DIFFER') { console.log(`BSEREF_VERDICT=DIFFER n=${differCount}`); process.exit(3); }
  console.log(`BSEREF_VERDICT=UNMEASURED cause=${out.cause}`);
  process.exit(4);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.log(`BSEREF_VERDICT=UNMEASURED cause=${err.message}${err.cause ? ` (${err.cause.message ?? err.cause})` : ''}`);
    process.exit(4);
  });
}
