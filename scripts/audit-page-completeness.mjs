#!/usr/bin/env node
// Module 3 pass mark (D99 to D101) measured on a slot's public pages. Read-only: GETs only, nothing written to any
// database, and from other sites only "has a value: yes/no" is kept (never their numbers, never GMP).
//
//   node scripts/audit-page-completeness.mjs [--base https://ipodhan.com] [--out dir] [--days 30] [--gate]
//                                           [--save dir]
//
// --days  how long a closed or listed IPO stays "current" (default 30; open and upcoming are always current)
// --save  keep each page's text (ours and Chittorgarh's) for scripts/page_score.py; keep it outside --out, the
//         folder a workflow uploads
// --gate  exit 1 when any field fails. Exit 2 when the run itself cannot be trusted.
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { anchorListProblems } from './lib/anchor-list-check.mjs';
import { attachReferencePages, parseReport82Row } from './lib/reference-diff.mjs';
import { snapshot } from './lib/page-night.mjs';
import { CLASSES, FIELDS, PASS, REASON_TEXT, classify, notApplicable, pageText, readOtherSite, readSitePage, unknownNoteWording } from './lib/page-completeness.mjs';

const { values: args } = parseArgs({
  options: {
    base: { type: 'string', default: 'https://ipodhan.com' },
    out: { type: 'string', default: 'page-completeness-report' },
    days: { type: 'string', default: '30' },
    gate: { type: 'boolean', default: false },
    save: { type: 'string' },
  },
});
const UA = 'Mozilla/5.0 (compatible; data-completeness-check)';
const REF_BASE = 'https://webnodejs.chittorgarh.com/cloud/report/data-read';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, headers = {}) {
  let last;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(45_000) });
      if (res.status === 404) return { status: 404, body: null };
      if (res.ok) return { status: res.status, body: await res.text() };
      last = `HTTP ${res.status}`;
    } catch (error) {
      last = `${error.message}${error.cause ? ` (${error.cause.code ?? error.cause.message})` : ''}`;
    }
    await sleep(2000 * (attempt + 1));
  }
  return { status: 0, body: null, error: last };
}
const getJson = async (url, headers) => {
  const r = await get(url, headers);
  if (!r.body) throw new Error(`${url}: ${r.error ?? `HTTP ${r.status}`}`);
  return JSON.parse(r.body);
};

const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10); // IST calendar day
const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - Number(args.days) * 86_400_000).toISOString().slice(0, 10);
const day = (v) => (v ? String(v).slice(0, 10) : null);

async function currentIpos() {
  const all = [];
  for (let page = 1; page <= 50; page += 1) {
    const body = await getJson(`${args.base}/api/ipos?limit=100&page=${page}`);
    const rows = body.data ?? body.ipos ?? [];
    all.push(...rows);
    if (!(body.pagination?.hasMore ?? page < (body.pagination?.totalPages ?? 1))) break;
  }
  return all.filter((r) =>
    r.status === 'OPEN' || r.status === 'UPCOMING' ||
    (r.status === 'CLOSED' && day(r.closeDate) >= cutoff) ||
    (r.status === 'LISTED' && day(r.listingDate) >= cutoff));
}

async function referenceRows() {
  const out = [];
  const year = Number(today.slice(0, 4));
  for (const y of [year - 1, year]) {
    for (const category of ['mainboard', 'sme']) {
      const seen = new Set();
      for (let page = 1; page <= 60; page += 1) {
        const url = `${REF_BASE}/82/${page}/10/${y}/${y}-${String(y + 1).slice(2)}/0/${category}/0?search=&v=15-11`;
        const body = await getJson(url, { Referer: 'https://www.chittorgarh.com/', Accept: 'application/json' });
        const fresh = (body.reportTableData ?? []).map(parseReport82Row).filter((r) => r.refSlug && !seen.has(r.refSlug));
        fresh.forEach((r) => seen.add(r.refSlug));
        out.push(...fresh);
        if (fresh.length === 0) break;
      }
    }
  }
  return out;
}

function save(path, content) {
  if (args.save) writeFileSync(`${args.save}/${path}`, content);
}

async function other(url, site, keepAs) {
  if (!url) return { state: 'no page', has: {} };
  const r = await get(url);
  if (!r.body) return { state: r.status === 404 ? 'no page' : 'unread', has: {} };
  const text = pageText(r.body);
  if (keepAs) save(keepAs, text);
  return { state: 'read', has: readOtherSite(text, site, today) };
}

const ipos = await currentIpos();
if (ipos.length === 0) { console.error('no current IPO found: the run proves nothing'); process.exit(2); }
const mapped = attachReferencePages(ipos, await referenceRows());
const results = [];
const saved = [];
if (args.save) for (const d of ['pg', 'cg']) mkdirSync(`${args.save}/${d}`, { recursive: true });
const unknownWording = new Set();
for (const ipo of mapped) {
  const page = await get(`${args.base}/ipos/${ipo.slug}`);
  if (!page.body) { results.push({ slug: ipo.slug, unread: page.error ?? `HTTP ${page.status}` }); continue; }
  const api = await getJson(`${args.base}/api/ipos/${ipo.slug}`);
  const detail = api.data ?? api;
  const reasons = detail.blankReasons ?? detail.ipo?.blankReasons ?? detail.metadata?.blankReasons ?? {};
  const text = pageText(page.body);
  save(`pg/${ipo.slug}.txt`, text);
  saved.push({
    slug: ipo.slug, segment: ipo.segment, exchanges: detail.ipo?.listingExchanges ?? ipo.listingExchanges ?? [],
    open: day(ipo.openDate), close: day(ipo.closeDate), status: ipo.status, issueType: detail.ipoDetails?.issueType ?? null,
  });
  const ours = readSitePage(text, today);
  unknownNoteWording(text).forEach((w) => unknownWording.add(w));
  Object.values(ours).forEach((v) => { if (v.unknown) unknownWording.add(v.words); });
  Object.values(reasons).forEach((r) => { const code = r?.reason ?? r; if (typeof code === 'string' && !REASON_TEXT[code]) unknownWording.add(`reason code ${code}`); });
  const cg = await other(ipo.verifierUrl, 'cg', `cg/${ipo.slug}.txt`);
  const ipw = await other(`https://ipowatch.in/${ipo.slug.replace(/-ltd$|-limited$/, '')}-ipo-details/`, 'ipowatch');
  const ctx = {
    today, segment: ipo.segment, status: ipo.status, openDate: day(ipo.openDate), listingDate: day(ipo.listingDate),
    saleType: ours.saleType.text,
  };
  const fields = {};
  for (const f of FIELDS) {
    const na = notApplicable(f.key, ctx);
    const reason = f.reasonKey ? (reasons[f.reasonKey] ?? null) : null;
    const apiReason = typeof reason === 'string' ? reason : reason?.reason ?? null;
    const unread = cg.state === 'unread' || ipw.state === 'unread';
    const row = { class: classify({ key: f.key, ours: ours[f.key], na, cg: cg.has[f.key], ipw: ipw.has[f.key], apiReason, unread }) };
    if (row.class !== 'value') Object.assign(row, { words: ours[f.key].words, reason: na ?? apiReason, cg: !!cg.has[f.key], ipowatch: !!ipw.has[f.key] });
    fields[f.key] = row;
  }
  results.push({ slug: ipo.slug, status: ipo.status, segment: ipo.segment, chittorgarh: cg.state, ipowatch: ipw.state, fields, anchorList: anchorListProblems(page.body), snapshot: snapshot(detail) });
  await sleep(200);
}

save('ipos.json', JSON.stringify(saved));

const read = results.filter((r) => r.fields);
const empty = () => Object.fromEntries(CLASSES.map((c) => [c, 0]));
const perField = FIELDS.map((f) => {
  const n = empty();
  read.forEach((r) => { n[r.fields[f.key].class] += 1; });
  return { key: f.key, block: f.block, label: f.label, ...n };
});
const perIpo = read.map((r) => ({ slug: r.slug, status: r.status, failing: FIELDS.filter((f) => !PASS.has(r.fields[f.key].class) && r.fields[f.key].class !== 'not_measurable').map((f) => f.key) }));
const totals = empty();
perField.forEach((f) => CLASSES.forEach((c) => { totals[c] += f[c]; }));
const sources = { chittorgarhPagesRead: read.filter((r) => r.chittorgarh === 'read').length, ipowatchPagesRead: read.filter((r) => r.ipowatch === 'read').length };
const summary = { base: args.base, date: today, currentIpos: ipos.length, pagesRead: read.length, fields: FIELDS.length, ...sources, totals, unknownWording: [...unknownWording] };

const table = [
  `# Page completeness, ${today}, ${args.base}`,
  `${read.length} of ${ipos.length} current IPO pages read, ${FIELDS.length} fields each. Chittorgarh page read for ${sources.chittorgarhPagesRead}, ipowatch for ${sources.ipowatchPagesRead}.`,
  `Cells: ${CLASSES.map((c) => `${c} ${totals[c]}`).join(', ')}.`,
  '', '| Block | Field | Value | Not applicable | Valid reason | Not measurable yet | Fail: both sites have it | Fail: one site has it | Fail: no proven reason |', '|---|---|---|---|---|---|---|---|---|',
  ...perField.map((f) => `| ${f.block} | ${f.label} | ${CLASSES.map((c) => f[c]).join(' | ')} |`),
  '', '| IPO | Status | Failing fields |', '|---|---|---|',
  ...[...perIpo].sort((a, b) => b.failing.length - a.failing.length).map((i) => `| ${i.slug} | ${i.status} | ${i.failing.length} |`),
].join('\n');

mkdirSync(args.out, { recursive: true });
writeFileSync(`${args.out}/page-completeness.json`, JSON.stringify({ summary, perField, perIpo, results }, null, 1));
writeFileSync(`${args.out}/page-completeness.md`, `${table}\n`);
console.log(JSON.stringify(summary));
if (unknownWording.size) console.warn(`warning: blank wording not in the page's list, counted as fails: ${[...unknownWording].join(' | ')}`);

// A run that could not read our own pages or the comparison site must never read as a pass or a gap.
if (read.length < ipos.length * 0.95 || sources.chittorgarhPagesRead < read.length * 0.5) {
  console.error(`untrusted run: ${read.length}/${ipos.length} of our pages and ${sources.chittorgarhPagesRead} Chittorgarh pages read`);
  process.exit(2);
}
const failing = totals.fail_two_sites + totals.fail_one_site + totals.fail_no_proof;
if (args.gate && failing > 0) { console.error(`${failing} field cells fail the pass mark`); process.exit(1); }
