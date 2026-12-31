#!/usr/bin/env node
/**
 * Read-only: the live subscription of every OPEN IPO at NSE and BSE, read with the served release's
 * own scraper readers, printed beside what the site shows (row E-sub-compare-exchange).
 * Writes nothing and opens no database: stored figures come from the slot's public API.
 *
 * Run by `.github/workflows/subscription-exchange-readings.yml` with tsx:
 *   RELEASE=<served release> SITE=https://ipodhan.com tsx scripts/ops/subscription-exchange-reading.mjs
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** The scraper wakes every 30 minutes; a few minutes more for the cycle itself. */
export const REFRESH_MINUTES = 35;

const FIELDS = [
  ['total', 'totalSubscription', 'totalSharesBid', 'totalSubscription'],
  ['qib', 'qibSubscription', 'qibSharesBid', 'qibSubscription'],
  ['nii', 'niiSubscription', 'niiSharesBid', 'niiSubscription'],
  ['bnii', 'bNIISubscription', 'bNiiSharesBid', 'bNIISubscription'],
  ['snii', 'sNIISubscription', 'sNiiSharesBid', 'sNIISubscription'],
  ['retail', 'retailSubscription', 'retailSharesBid', 'retailSubscription'],
  ['employee', 'employeeSubscription', 'employeeSharesBid', 'employeeSubscription'],
];

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

export const ist = (value) =>
  value ? `${new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })} IST` : '-';

const show = (times, shares) => `${times ?? '-'}x/${shares ?? '-'}`;

/** One field: what the site holds against what the exchange says. */
export function verdict(stored, live, lagMinutes) {
  const [st, sb] = stored;
  const [lt, lb] = live;
  if (st === null && sb === null && lt === null && lb === null) return 'BOTH_BLANK';
  if (st === null && sb === null) return 'SITE_BLANK';
  if (lt === null && lb === null) return 'EXCHANGE_BLANK';
  const timesDiffer = st !== null && lt !== null && Math.abs(st - lt) > 0.01;
  const sharesDiffer = sb !== null && lb !== null && sb !== lb;
  if (!timesDiffer && !sharesDiffer) {
    // Nothing on one side to hold against the other is not a match.
    return (st !== null && lt !== null) || (sb !== null && lb !== null) ? 'MATCH' : 'NOT_COMPARABLE';
  }
  if (lagMinutes > 0 && lagMinutes <= REFRESH_MINUTES) return 'DIFF_WITHIN_ONE_REFRESH';
  return 'DIFF';
}

/**
 * Rows of one IPO: every category, site beside NSE and BSE. The verdict is against `reference`.
 * BSE's demand table holds BSE's own book only, so it judges only a figure that is BSE's book too.
 */
export function compareRows(stored, nse, bse) {
  const reference = nse ? 'NSE' : bse && stored?.scope === 'BSE_ONLY' ? 'BSE' : null;
  const live = nse ?? (reference ? bse : null);
  const lagMinutes =
    stored?.timestamp && live?.timestamp && live.exchangeTimed
      ? Math.round((new Date(live.timestamp) - new Date(stored.timestamp)) / 60000)
      : 0;
  const rows = FIELDS.map(([name, storedTimes, bidKey, liveTimes]) => {
    const pick = (src, timesKey) => [num(src?.[timesKey]), num(src?.[bidKey])];
    const s = pick(stored, storedTimes);
    const n = pick(nse, liveTimes);
    const b = pick(bse, liveTimes);
    return {
      name,
      site: show(...s),
      nse: nse ? show(...n) : 'not read',
      bse: bse ? show(...b) : 'not read',
      verdict: reference ? verdict(s, reference === 'NSE' ? n : b, lagMinutes) : 'NOT_CHECKED',
    };
  });
  return { reference, lagMinutes, rows };
}

/** Why the OD-277 rule blanked an NSE SME's NII: the parts of its condition, from NSE's raw answer. */
export function marketMakerDiagnosis(detail) {
  const digits = (v) => {
    const n = Number(String(v ?? '').replace(/,/g, ''));
    return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : undefined;
  };
  let reserved;
  for (const row of detail?.issueInfo?.dataList ?? []) {
    const m = /market\s*maker\s*portion\s*of\s*([\d,]+)/i.exec(String(row?.value ?? ''));
    if (m) { reserved = digits(m[1]); break; }
  }
  const bids = detail?.bidDetails ?? [];
  const sub = bids.filter((r) => String(r?.srNo ?? '').replace(/\s/g, '').toLowerCase().startsWith('2.1('));
  const own = sub.find((r) => digits(r.noOfshareBid) === reserved && digits(r.noofapplication) === 1);
  return {
    reserved: reserved ?? null,
    subRows: sub.length,
    result: !reserved
      ? 'NO_MARKET_MAKER_PORTION_IN_ISSUE_INFO'
      : sub.length === 0
        ? 'NO_2.1(x)_SUB_ROWS'
        : own
          ? 'MARKET_MAKER_BID_VISIBLE'
          : 'NO_SUB_ROW_WITH_THE_RESERVED_SHARES_AND_ONE_APPLICATION',
  };
}

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (ipodhan read-only check)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function attempt(label, fn) {
  try {
    return await fn();
  } catch (error) {
    console.log(`${label} READ FAILED: ${error.message}${error.cause ? ` (${error.cause.code ?? error.cause.message})` : ''}`);
    return null;
  }
}

async function main() {
  const { RELEASE, SITE } = process.env;
  if (!RELEASE || !SITE) throw new Error('RELEASE and SITE are required');
  const reader = (file) => import(pathToFileURL(path.join(RELEASE, 'scraper/src/scrapers', file)).href);
  const nseApi = await reader('nse-api-client.ts');
  const bseApi = await reader('bse-api-scraper.ts');

  const open = (await getJson(`${SITE}/api/ipos?status=OPEN&limit=50`)).data ?? [];
  console.log(`site=${SITE} read_at=${ist(Date.now())} open_ipos=${open.length}`);
  let read = 0;
  for (const ipo of open) {
    console.log(`\n===== ${ipo.slug} (${ipo.segment}, symbol=${ipo.symbol ?? '-'}, bseIpoNo=${ipo.bseIpoNo ?? '-'}) =====`);
    const history = await attempt('SITE', () => getJson(`${SITE}/api/subscription/history/${ipo.id}`));
    const stored = [...(history?.data ?? [])].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))[0] ?? null;
    const siteRead = Date.now();
    const nse = ipo.symbol ? await attempt('NSE', () => nseApi.fetchConsolidatedSubscription(ipo.symbol, ipo.companyName)) : null;
    const nseRead = Date.now();
    const bse = ipo.bseIpoNo ? await attempt('BSE', () => bseApi.fetchBSESubscription(ipo.bseIpoNo, ipo.companyName)) : null;
    const bseRead = Date.now();
    if (nse || bse) read += 1;
    console.log(`site figure as of ${ist(stored?.timestamp)} (read ${ist(siteRead)})`);
    console.log(`NSE ${nse ? `as of ${ist(nse.timestamp)}, book=${nse.coverage ?? '-'}` : 'not read'} (read ${ist(nseRead)})`);
    console.log(`BSE ${bse ? `as of ${ist(bse.timestamp)}` : 'not read'} (read ${ist(bseRead)})`);
    if (!history) { console.log('NOT CHECKED: the site figure was not read'); continue; }
    const { reference, lagMinutes, rows } = compareRows(stored, nse, bse);
    console.log(`verdict against ${reference ?? 'nothing'}, exchange newer by ${lagMinutes} min`);
    console.log(`shares offered: site=${stored?.sharesOffered ?? '-'} NSE=${nse?.sharesOffered ?? '-'} BSE=${bse?.sharesOffered ?? '-'}`);
    console.log('category | site times/shares bid | NSE | BSE | verdict');
    for (const r of rows) console.log(`${r.name} | ${r.site} | ${r.nse} | ${r.bse} | ${r.verdict}`);

    // NSE SME only: the raw category rows behind the figures (the NII blank of OD-277).
    if (ipo.segment === 'SME' && ipo.symbol) {
      const detail = await attempt('NSE raw', () => nseApi.fetchNSEIPODetailPayload(ipo.symbol, 'SME'));
      if (detail?.bidDetails?.length) {
        for (const row of detail.bidDetails) console.log(`NSE_RAW_BID ${JSON.stringify(row)}`);
        for (const row of detail.issueInfo?.dataList ?? []) {
          if (/market\s*maker/i.test(JSON.stringify(row))) console.log(`NSE_RAW_INFO ${JSON.stringify(row)}`);
        }
        console.log(`NSE_MARKET_MAKER ${JSON.stringify(marketMakerDiagnosis(detail))}`);
      }
    }
  }
  console.log(`\nread_done open_ipos=${open.length} with_exchange_figures=${read}`);
  if (open.length > 0 && read === 0) throw new Error('no exchange figure could be read for any open IPO');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    // The NSE session and logger keep handles open; let stdout drain first.
    () => process.stdout.write('', () => process.exit(0)),
    (error) => {
      console.log(`READING FAILED: ${error.message}`);
      process.stdout.write('', () => process.exit(1));
    },
  );
}
