#!/usr/bin/env node
// Release value check (D112): every value the candidate changes on the current IPO pages, judged against the offer
// document, the exchange price file or arithmetic. Read-only: GETs only, no database, no scraper.
//
//   node scripts/audit-release-values.mjs [--prod url] [--staging url] [--out dir] [--filings dir] [--days 30]
//        [--verdicts file.json] [--owners file.json] [--withheld file.json] [--all] [--gate] [--copies dir]
//   node scripts/audit-release-values.mjs --probe unread.json [--prod url]       read the documents only, list the unread
//   node scripts/audit-release-values.mjs --snapshot file.json [--prod url]       save one slot's values
//   node scripts/audit-release-values.mjs --before a.json --after b.json [...]    judge two saved snapshots
//
// What goes blank at the moment of a deploy, before any re-read: snapshot staging, deploy the candidate to staging,
// snapshot again at once (before the next 30 minute scraper cycle), then --before/--after with --gate.
// --withheld  the candidate's read-time hiding rules, applied to production values:
//             [{ "key": "regex on the field", "below": n?, "pr": "...", "why": "..." }]
// --filings   folder of <slug>.txt[.gz] offer document text; others are downloaded from the page's own document links
// --verdicts  values settled by hand: [{ slug, key, value, verdict, source, note }]; a new value is judged again
// --owners    { "regex on the field": "PR or switch" }, printed beside each listed value
// --copies    the server's stored copies, <sha256>.pdf, read only when a document's source cannot be reached
// --all       also judge values that did not change (use with --staging = --prod to audit one slot)
// --gate      exit 1 when a changed value is wrong or a proven value goes blank. Exit 2 when the run is untrusted.
// Needs pdftotext and unzip for documents that are not in --filings.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { attachReferencePages, parseReport82Row } from './lib/reference-diff.mjs';
import { pageText } from './lib/page-completeness.mjs';
import { pageRules } from './lib/page-rules.mjs';
import { markNotRead, readFilings } from './lib/release-documents.mjs';
import { cells, diffCells, withheldRows, filingLines, judge, lostReads, pageCells, pageFlags, readSecondOpinion, renderReport, holdsBack, ruleFindings, sameValue, secondOpinionText, staleSubscription, summarize } from './lib/release-values.mjs';

const { values: args } = parseArgs({
  options: {
    prod: { type: 'string', default: 'https://ipodhan.com' },
    staging: { type: 'string', default: 'https://staging.ipodhan.com' },
    out: { type: 'string', default: 'release-value-report' },
    filings: { type: 'string' }, verdicts: { type: 'string' }, owners: { type: 'string' }, withheld: { type: 'string' },
    copies: { type: 'string' }, probe: { type: 'string' }, snapshot: { type: 'string' }, before: { type: 'string' }, after: { type: 'string' },
    days: { type: 'string', default: '30' },
    all: { type: 'boolean', default: false }, gate: { type: 'boolean', default: false },
  },
});

const UA = 'Mozilla/5.0 (compatible; data-check)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, headers = {}, binary = false, failed = () => {}) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(90_000) });
      if (res.ok) return binary ? Buffer.from(await res.arrayBuffer()) : await res.text();
      failed(`HTTP ${res.status}`);
      if (res.status === 404) return null;
    } catch (error) {
      failed(error.cause?.code || error.cause?.message || error.message);
      if (attempt === 2) console.warn(`unread ${url}: ${error.message}${error.cause ? ` (${error.cause.code ?? error.cause.message})` : ''}`);
    }
    await sleep(2000 * (attempt + 1));
  }
  return null;
}
const getJson = async (url, headers) => {
  const body = await get(url, headers);
  return body === null ? null : JSON.parse(body);
};
const readJson = (path, fallback) => (path ? JSON.parse(readFileSync(path, 'utf8')) : fallback);
const day = (v) => (v ? String(v).slice(0, 10) : null);
const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

async function currentSlugs(base) {
  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - Number(args.days) * 86_400_000).toISOString().slice(0, 10);
  const rows = [];
  for (let page = 1; page <= 50; page += 1) {
    const body = await getJson(`${base}/api/ipos?limit=100&page=${page}`);
    if (!body) throw new Error(`${base}/api/ipos page ${page} unread`);
    rows.push(...body.data);
    if (body.data.length < 100) break;
  }
  return rows.filter((r) => r.status === 'OPEN' || r.status === 'UPCOMING' ||
    (r.status === 'CLOSED' && day(r.closeDate) >= cutoff) || (r.status === 'LISTED' && day(r.listingDate) >= cutoff));
}

// Page text of each IPO, for the page rules; kept out of the saved snapshots.
const pageTexts = new Map();
async function snapshot(base, slugs) {
  const out = {};
  for (const slug of slugs) {
    out[slug] = await getJson(`${base}/api/ipos/${slug}`);
    const page = out[slug] && (await get(`${base}/ipos/${slug}`));
    if (page) {
      Object.assign(out[slug], { page: pageCells(page), pageFlags: pageFlags(page) });
      pageTexts.set(slug, pageText(page));
    }
    await sleep(150);
  }
  return out;
}

// Chittorgarh page per IPO, found through its report 82 listing.
async function secondOpinions(rows) {
  const refs = [];
  const year = Number(today.slice(0, 4));
  for (const y of [year - 1, year]) {
    for (const category of ['mainboard', 'sme']) {
      const seen = new Set();
      for (let page = 1; page <= 60; page += 1) {
        const url = `https://webnodejs.chittorgarh.com/cloud/report/data-read/82/${page}/10/${y}/${y}-${String(y + 1).slice(2)}/0/${category}/0?search=&v=15-11`;
        const body = await getJson(url, { Referer: 'https://www.chittorgarh.com/', Accept: 'application/json' });
        const fresh = (body?.reportTableData ?? []).map(parseReport82Row).filter((r) => r.refSlug && !seen.has(r.refSlug));
        fresh.forEach((r) => seen.add(r.refSlug));
        refs.push(...fresh);
        if (!fresh.length) break;
      }
    }
  }
  const out = {};
  for (const row of attachReferencePages(rows, refs)) {
    if (!row.verifierUrl?.includes('chittorgarh.com')) continue;
    const html = await get(row.verifierUrl);
    if (!html) continue;
    out[row.slug] = readSecondOpinion(secondOpinionText(html));
    await sleep(300);
  }
  return out;
}

const work = join(tmpdir(), 'release-value-docs');

const run = promisify(execFile);
const BIG = 256 * 1024 * 1024;

async function pdfText(pdf, stem) {
  const file = `${stem}.pdf`;
  writeFileSync(file, pdf);
  try {
    return (await run('pdftotext', ['-layout', file, '-'], { maxBuffer: BIG })).stdout;
  } finally {
    rmSync(file, { force: true });
  }
}

// The document itself, or why it could not be had (the record names it).
async function fetchDoc(url) {
  let why = 'no answer';
  const body = await get(url, { Referer: new URL(url).origin }, true, (reason) => { why = reason; });
  return body ? { body } : { why };
}

async function toText(body, stem) {
  if (body.subarray(0, 4).toString() === '%PDF') return pdfText(body, stem);
  const zip = `${stem}.zip`;
  writeFileSync(zip, body);
  try {
    const names = (await run('unzip', ['-Z1', zip])).stdout.split('\n').filter((n) => /\.pdf$/i.test(n));
    const texts = [];
    for (const [i, n] of names.entries()) {
      const member = await run('unzip', ['-p', zip, n.replace(/[[\]*?]/g, '\\$&')], { encoding: 'buffer', maxBuffer: BIG });
      texts.push(await pdfText(member.stdout, `${stem}-${i}`));
    }
    return texts.join('\f');
  } finally {
    rmSync(zip, { force: true });
  }
}

const documentsNotRead = {};
const documentsFromCopy = {};
const documentsChanged = {};
async function filingsFor(slug, detail) {
  if (args.filings) {
    for (const name of [`${slug}.txt.gz`, `${slug}.txt`]) {
      const path = join(args.filings, name);
      if (!existsSync(path)) continue;
      const raw = readFileSync(path);
      return [{ type: 'offer document', lines: filingLines(name.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8')) }];
    }
  }
  const got = await readFilings(slug, detail, { cacheDir: work, copiesDir: args.copies, fetchDoc, toText });
  if (got.unread.length) documentsNotRead[slug] = got.unread;
  if (got.fromCopy.length) documentsFromCopy[slug] = got.fromCopy;
  if (got.changed.length) documentsChanged[slug] = got.changed;
  return got.filings;
}
async function readAllDocuments(slugs, details) {
  mkdirSync(work, { recursive: true });
  const documents = new Map();
  const queue = [...slugs];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let slug = queue.shift(); slug; slug = queue.shift()) documents.set(slug, await filingsFor(slug, details[slug]));
  }));
  return documents;
}

const bhav = new Map();
async function bhavcopy(isoDay) {
  if (bhav.has(isoDay)) return bhav.get(isoDay);
  const [y, m, d] = isoDay.split('-');
  const nse = await get(`https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_${d}${m}${y}.csv`);
  const bse = await get(`https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_${y}${m}${d}_F_0000.CSV`);
  const table = (csv) => (csv ?? '').split('\n').map((l) => l.split(',').map((c) => c.trim()));
  const value = { nse: table(nse), bse: table(bse) };
  bhav.set(isoDay, value);
  return value;
}
async function listingDay(ipo) {
  if (!ipo.listingDate || day(ipo.listingDate) > today) return [];
  const { nse, bse } = await bhavcopy(day(ipo.listingDate));
  const out = [];
  const row = (exchange, r, columns) => ({ exchange, ...Object.fromEntries(Object.entries(columns).map(([k, i]) => [k, Number(r[i])])) });
  const n = nse.find((r) => r[0] === ipo.symbol);
  if (n) out.push(row('NSE', n, { open: 4, high: 5, low: 6, close: 8 }));
  const col = (name) => bse[0]?.indexOf(name) ?? -1;
  const b = ipo.isin ? bse.find((r) => r[col('ISIN')] === ipo.isin) : null;
  if (b) out.push(row('BSE', b, { open: col('OpnPric'), high: col('HghPric'), low: col('LwPric'), close: col('ClsPric') }));
  return out;
}

// The nightly check runs this first: it fills the text cache and says which stored copies the server has to hand over.
if (args.probe) {
  const slugs = (await currentSlugs(args.prod)).map((r) => r.slug);
  const details = {};
  for (const slug of slugs) {
    details[slug] = (await getJson(`${args.prod}/api/ipos/${slug}`)) ?? {};
    await sleep(150);
  }
  await readAllDocuments(slugs, details);
  writeFileSync(args.probe, JSON.stringify(documentsNotRead));
  console.log(`documents not read at the source: ${Object.values(documentsNotRead).flat().length}`);
  process.exit(slugs.length ? 0 : 2);
}

if (args.snapshot) {
  const slugs = (await currentSlugs(args.prod)).map((r) => r.slug);
  const taken = await snapshot(args.prod, slugs);
  writeFileSync(args.snapshot, JSON.stringify(taken));
  const missed = slugs.filter((s) => !taken[s]);
  console.log(`saved ${slugs.length - missed.length} of ${slugs.length} IPOs from ${args.prod} to ${args.snapshot}`);
  process.exit(slugs.length && missed.length < slugs.length * 0.1 ? 0 : 2);
}

mkdirSync(args.out, { recursive: true });
let before;
let after;
if (args.before || args.after) {
  before = readJson(args.before);
  after = readJson(args.after);
} else {
  const slugs = (await currentSlugs(args.prod)).map((r) => r.slug);
  before = await snapshot(args.prod, slugs);
  after = args.staging === args.prod ? before : await snapshot(args.staging, slugs);
}
writeFileSync(join(args.out, 'prod.json'), JSON.stringify(before));
writeFileSync(join(args.out, 'staging.json'), JSON.stringify(after));

const slugs = Object.keys(before);
if (!slugs.length) { console.error('no current IPO found: the run proves nothing'); process.exit(2); }
const unread = slugs.filter((s) => !before[s] || !after[s]);
const hand = readJson(args.verdicts, []);
const cg = await secondOpinions(slugs.filter((s) => after[s]).map((s) => ({ ...after[s].ipo })));
const withheld = readJson(args.withheld, []);
const rows = [];
let noDocument = 0;
const staleSubscriptions = [];
const ruleFound = [];
const documents = await readAllDocuments(slugs.filter((s) => !unread.includes(s)), after);
for (const slug of slugs) {
  if (unread.includes(slug)) continue;
  if (pageTexts.has(slug)) {
    // The API wraps the detail in `data`; the rules read the detail itself.
    const found = pageRules({ detail: after[slug].data ?? after[slug], text: pageTexts.get(slug), docs: documents.get(slug) ?? [], today });
    ruleFound.push(...found.map((f) => ({ slug, ...f })));
  }
  const prodDetail = before[slug];
  const stagingDetail = after[slug];
  const changes = diffCells(prodDetail, stagingDetail);
  const rules = ruleFindings(stagingDetail);
  const current = cells(stagingDetail);
  if (staleSubscription(prodDetail, stagingDetail)) staleSubscriptions.push(slug);
  const moved = new Set(changes.map((c) => c.key));
  const extra = [...current.keys()].filter((k) => !moved.has(k) && !(staleSubscriptions.includes(slug) && k.startsWith('subscription.')) && (args.all || rules.some((r) => r.keys.includes(k))))
    .map((key) => ({ key, before: current.get(key), after: current.get(key), change: 'same' }));
  const hidden = withheldRows(prodDetail, withheld);
  const todo = [...changes, ...extra, ...hidden];
  if (!todo.length) continue;
  const filings = documents.get(slug) ?? [];
  if (!filings.length) noDocument += 1;
  const exchange = { listingDay: await listingDay(stagingDetail.ipo) };
  for (const change of todo) {
    // A value going blank is judged as it stands on production: was it right?
    const blanked = change.change === 'blanked' || change.change === 'blanked_at_deploy';
    const value = blanked ? change.before : change.after;
    const detail = blanked ? prodDetail : stagingDetail;
    rows.push({
      slug, ...change,
      ...judge({
        key: change.key, value, detail, rules: blanked ? ruleFindings(prodDetail) : rules, filings, cg: cg[slug], exchange,
        hand: hand.find((h) => h.slug === slug && h.key === change.key && sameValue(h.value, value)),
      }),
    });
  }
}

markNotRead(rows, documentsNotRead);
for (const [label, list] of [['DOCUMENTS_NOT_READ', documentsNotRead], ['DOCUMENTS_FROM_COPY', documentsFromCopy], ['DOCUMENTS_CHANGED', documentsChanged]]) {
  for (const [slug, docs] of Object.entries(list)) for (const d of docs) console.log(`${label} ${slug} ${d.type} ${d.url} ${d.why ?? d.note}`);
}
const summary = { documentsNotRead: Object.values(documentsNotRead).flat().length, documentsFromStoredCopy: Object.values(documentsFromCopy).flat().length, ...summarize(rows), currentIpos: slugs.length, comparedIpos: slugs.length - unread.length, ipoWithoutDocument: noDocument, secondOpinionPages: Object.keys(cg).length, subscriptionNotCompared: staleSubscriptions.length };
const header = `# Release value check, ${today}\n\nProduction ${args.prod} against ${args.staging}. ${summary.comparedIpos} of ${summary.currentIpos} current IPOs compared; ${noDocument} had no readable offer document; ${summary.secondOpinionPages} Chittorgarh pages read. Subscription not compared on ${staleSubscriptions.length} IPOs where staging holds an older or no reading.`;
writeFileSync(join(args.out, 'release-values.json'), JSON.stringify({ summary, unread, rows, pageRules: ruleFound, documentsNotRead, documentsFromCopy, documentsChanged }, null, 1));
writeFileSync(join(args.out, 'release-values.md'), renderReport({ summary, rows, unread, owners: readJson(args.owners, {}), header }));
console.log(JSON.stringify(summary));

if (summary.comparedIpos < slugs.length * 0.9) { console.error(`untrusted run: ${summary.comparedIpos}/${slugs.length} IPOs compared`); process.exit(2); }
const lost = lostReads(before, after);
if (lost.length) console.error(`readable before, not after: ${lost.join(', ')}`);
if (args.gate && lost.length) process.exit(1);
const bad = holdsBack(rows);
if (args.gate && bad.length) { console.error(`${bad.length} values hold the release back`); process.exit(1); }
