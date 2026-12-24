#!/usr/bin/env node
// Says what the nightly "Document gaps reading" list gained since the one before it, so a value a live IPO's
// document refused or could not give is seen the same day (E-doc-nightly-list-reader). Read-only.
//
// Usage: node scripts/ops/document-gaps-new.mjs [--latest <log> --latest-at <ISO> [--previous <log>]] [--now ISO] [--max-age-hours 20]
// Without --latest the logs of the scheduled (production) runs are read with `gh api`.
// Exit 1 when the list is missing, old or unreadable: that is never the same as "nothing new".
//
// Daily check: `tsx scripts/ops/document-gaps-new.mjs --chittorgarh` also counts, per field, the values a live IPO
// does not show on ipodhan.com although Chittorgarh prints one (D94), read with the scraper's own Chittorgarh
// fetcher (needs tsx and a built packages/shared). The first line is then one PASS or FAIL; exit 1 on FAIL.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { measureValuationTiles, valuationLine } from './valuation-tile-check.mjs';

const REPO = 'abhayla/IPODhan';
const WORKFLOW = 'document-gaps-reading.yml';
// The 07:30 check follows the 05:10 run by hours; yesterday's list is over 24 h old by then.
const MAX_AGE_HOURS = 20;
const MAX_LINES = 40;
// CLOSED is "closed, not yet listed", which is the just-closed set.
const LIVE = new Set(['UPCOMING', 'OPEN', 'CLOSED']);

// One `kind=count` per kind the list writer knows; the entries read must add up to them.
const HEADER = /^DOCUMENT_GAPS ipos=\d+((?: [a-z_]+=\d+)+)\s*$/;
const ENTRY = /^(\S+) \(([A-Z_]+)\) (refused|missed|unread|mismatch|newer_missing|unwitnessed|reread) (.+?): (.*)$/;
// Added to every line by the Actions log download.
const stripLogPrefix = (line) => line.replace(/^\uFEFF?(\d{4}-\d\d-\d\dT[\d:.]+Z )?/, '').replace(/\r$/, '');

/** `{ entries }` for a log that holds a whole list, `{ problem }` otherwise. */
export function parseList(log) {
  const lines = String(log ?? '').split('\n').map(stripLogPrefix);
  const at = lines.findIndex((l) => HEADER.test(l));
  if (at < 0) {
    const reason = lines.find((l) => /^(UNMEASURED|REFUSED|audit-document-value-gaps):/.test(l));
    return { problem: reason ?? 'no DOCUMENT_GAPS line in the log' };
  }
  const expected = [...lines[at].match(HEADER)[1].matchAll(/=(\d+)/g)].reduce((sum, m) => sum + Number(m[1]), 0);
  const entries = lines.slice(at + 1).flatMap((l) => {
    const m = l.match(ENTRY);
    return m ? [{ slug: m[1], status: m[2], kind: m[3], field: m[4], detail: m[5] }] : [];
  });
  if (entries.length !== expected) return { problem: `the list is cut: ${entries.length} of ${expected} entries read` };
  return { entries };
}

const keyOf = (e) => `${e.slug}|${e.kind}|${e.field}`;

/** Live entries that are not in the earlier list, or are there more often than before. */
export function newOrGrown(latest, previous) {
  const count = (list) => list.reduce((map, e) => map.set(keyOf(e), (map.get(keyOf(e)) ?? 0) + 1), new Map());
  const before = count(previous);
  const now = count(latest);
  const seen = new Set();
  // A waiting re-read is normal for a day; `overdueRereads` names the ones that stay.
  return latest.filter((e) => e.kind !== 'reread' && LIVE.has(e.status)).flatMap((e) => {
    const key = keyOf(e);
    if (seen.has(key) || now.get(key) <= (before.get(key) ?? 0)) return [];
    seen.add(key);
    return [{ ...e, was: before.get(key) ?? 0, count: now.get(key) }];
  });
}

const SITE = 'https://ipodhan.com';
const FETCHER = '../../scraper/src/services/field-plan-walk-chittorgarh-fetcher.ts';
const FINANCIALS = '../../scraper/src/scrapers/chittorgarh-detail-financials.ts';
const DETAIL = '../../scraper/src/scrapers/chittorgarh-detail-sector.ts';
const PART_YEAR = '../../scraper/src/services/part-year-copy.ts';
const NAMES = '../../packages/shared/src/utils/company-name-normalizer.ts';
// Where the public detail answer keeps each table's columns.
const API_PART = { ipos: 'ipo', ipo_details: 'ipoDetails', financial_data: 'financialData', anchor_investors: 'anchorInvestor' };
const blank = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** `ipos`: public detail answers. `ask`: the Chittorgarh fetcher. Only blank fields are asked. */
export async function countBlankButPrinted(ipos, fields, ask) {
  const out = { ipos: ipos.length, byField: {}, failed: 0, asked: 0 };
  for (const page of ipos) {
    for (const key of fields) {
      const [table, field] = key.split('.');
      if (!blank(page[API_PART[table]]?.[field])) continue;
      out.asked += 1;
      const answer = await ask(page.ipo.id, table, '', field);
      if (answer.outcome === 'SUPPLIED') out.byField[key] = (out.byField[key] ?? 0) + 1;
      else if (answer.outcome === 'CHECK_FAILED') out.failed += 1;
    }
  }
  return out;
}

// Every listed IPO is read once in this many days, so Chittorgarh gets about 30 detail pages a day.
const PART_YEAR_CYCLE_DAYS = 14;
const PART_YEAR_PAUSE_MS = 1000;
// A same-named row that opened further away than this is another issue, not this one.
const SAME_ISSUE_DAYS = 10;

/** Which day of the cycle reads this IPO. Fixed by the slug, so a longer list never moves another IPO's day. */
export function partYearDay(slug, cycleDays = PART_YEAR_CYCLE_DAYS) {
  let hash = 0;
  for (const ch of slug) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0;
  return hash % cycleDays;
}

/** The Chittorgarh page of a listed IPO, from its yearly lists: `{ url }`, or `{ reason }` naming why there is none. */
export function findChittorgarhPage(ipo, pages, normalize) {
  const name = normalize(ipo.companyName);
  const named = pages.filter((p) => normalize(p.name) === name);
  if (!named.length) return { reason: 'no Chittorgarh list row carries this company name' };
  const days = (p) => Math.abs(Date.parse(p.openDate) - Date.parse(ipo.openDate)) / 86_400_000;
  const near = ipo.openDate ? named.filter((p) => days(p) <= SAME_ISSUE_DAYS) : named;
  const urls = [...new Set(near.map((p) => p.url))];
  if (urls.length === 1) return { url: urls[0] };
  if (!urls.length) return { reason: `the name is on Chittorgarh only for another opening date (${named.map((p) => p.openDate).join(', ')})` };
  return { reason: `${urls.length} Chittorgarh pages carry this name` };
}

/**
 * Balance figures listed IPO pages show that are Chittorgarh's part-year column (OD-309). `day` picks one slice of the
 * cycle; `cycleDays: 1` reads all. Every IPO it cannot read is named with its reason in `unread`.
 */
export async function countPartYearCopies({ rows, pages, normalize, getPage, readTable, isCopy, columns, day, cycleDays = PART_YEAR_CYCLE_DAYS, pause = async () => {} }) {
  const out = { copies: [], unread: [], checked: 0, failed: 0, due: 0, of: rows.length, noPage: 0, cycleDays };
  for (const ipo of [...rows].sort((a, b) => a.slug.localeCompare(b.slug))) {
    const page = findChittorgarhPage(ipo, pages, normalize);
    if (page.reason) out.noPage += 1;
    if (partYearDay(ipo.slug, cycleDays) !== day % cycleDays) continue;
    out.due += 1;
    if (page.reason) { out.unread.push(`${ipo.slug}: ${page.reason}`); continue; }
    try {
      const stored = (await getPage(ipo.slug)).financialData ?? {};
      const held = columns.filter((c) => !blank(stored[c]));
      if (held.length) {
        await pause();
        const table = await readTable(page.url);
        if (!('periods' in table)) {
          out.unread.push(`${ipo.slug}: ${table.refused ? `financial table refused: ${table.refused}` : 'the page prints no financial table'} (${page.url})`);
          continue;
        }
        out.copies.push(...held.filter((c) => isCopy(table, c, stored[c])).map((c) => `${ipo.slug} ${c} ${stored[c]}`));
      }
      out.checked += 1;
    } catch (err) {
      out.failed += 1;
      const cause = [err?.message ?? String(err), err?.cause?.code, err?.cause?.message].filter(Boolean).join('; ');
      out.unread.push(`${ipo.slug}: read failed: ${cause.split('\n')[0]} (${page.url})`);
    }
  }
  return out;
}

export function partYearLine({ problem, copies = [], checked = 0, failed = 0, due = 0, of = 0, noPage = 0, cycleDays = 1 }) {
  const why = problem ?? (failed * 10 > due ? `${failed} of ${due} reads failed` : due > 0 && checked === 0 ? 'no listed IPO was read' : null);
  if (why) return `part-year figures on listed pages: NOT CHECKED (${why})`;
  const slice = cycleDays > 1 ? `today's 1/${cycleDays} of ${of}` : `all ${of}`;
  const unread = due - checked;
  return `part-year figures on listed pages: ${copies.length} (${checked} of ${due} IPOs read, ${slice} listed IPOs${unread ? `; ${unread} not read, named below` : ''}; ${noPage} listed IPOs have no Chittorgarh page)`;
}

const YEAR_LIST = 'https://webnodejs.chittorgarh.com/cloud/report/data-read/118/1/10';

/** Every issue Chittorgarh lists as opening in one calendar year (report 118 answers the whole year at once). */
async function readChittorgarhYear(year) {
  const res = await fetch(`${YEAR_LIST}/${year}/${year}-${String((year + 1) % 100).padStart(2, '0')}/0/all/0?search=&v=15-11`, {
    headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.chittorgarh.com/', Accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Chittorgarh ${year} list answered ${res.status}`);
  const rows = (await res.json()).reportTableData ?? [];
  // A year that has not started listing yet answers with no rows; an empty past year is a failed read.
  if (!rows.length && year < new Date().getUTCFullYear()) throw new Error(`Chittorgarh ${year} list is empty`);
  return rows.map((r) => ({
    name: String(r.Company ?? ''),
    openDate: String(r['~Issue_Open_Date'] ?? '').slice(0, 10),
    url: `https://www.chittorgarh.com/ipo/${r['~urlrewrite_folder_name']}/${r['~id']}/`,
  }));
}

export function dailyLine(gaps, chittorgarh, tiles, partYear) {
  const list = gaps.found === null || gaps.code ? 'list not checked' : `${gaps.found} new or grown${gaps.overdue ? `, ${gaps.overdue} overdue re-reads` : ''}`;
  const { problem, byField = {}, failed = 0, asked = 0, ipos = 0 } = chittorgarh;
  // A read that failed could hide a printed value, so more than one in ten failing is not a measurement.
  const why = problem ?? (ipos === 0 ? 'no live IPO was read' : failed * 10 > asked ? `${failed} of ${asked} reads failed` : null);
  const sorted = Object.entries(byField).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const total = sorted.reduce((sum, [, n]) => sum + n, 0);
  const detail = total ? ` (${sorted.map(([k, n]) => `${k} ${n}`).join(', ')})` : '';
  const count = why ? `NOT CHECKED (${why})` : `${total} on ${ipos} live IPOs${detail}${failed ? `, ${failed} reads failed` : ''}`;
  const valuation = tiles ? valuationLine(tiles) : null;
  const tilesOk = !tiles || (!tiles.mismatches?.length && !valuation.includes('NOT CHECKED'));
  const years = partYear ? partYearLine(partYear) : null;
  const yearsOk = !partYear || (!partYear.copies?.length && !years.includes('NOT CHECKED'));
  const ok = !gaps.code && gaps.found === 0 && !gaps.overdue && !why && total === 0 && tilesOk && yearsOk;
  return `${ok ? 'PASS' : 'FAIL'}: document gaps: ${list}; blank although Chittorgarh prints a value: ${count}${valuation ? `; ${valuation}` : ''}${years ? `; ${years}` : ''}`;
}

async function get(path) {
  const res = await fetch(`${SITE}${path}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  return res;
}
const getJson = async (path) => (await get(path)).json();
const getText = async (path) => (await get(path)).text();

async function listRows(status) {
  const rows = [];
  for (let page = 1, more = true; more; page += 1) {
    const body = await getJson(`/api/ipos?status=${status}&limit=100&page=${page}`);
    rows.push(...body.data);
    more = body.pagination.hasMore;
  }
  return rows;
}

async function measurePartYear({ cycleDays = PART_YEAR_CYCLE_DAYS } = {}) {
  try {
    const { readChittorgarhFinancialPeriods } = await import(FINANCIALS);
    const { fetchChittorgarhDetailHtml } = await import(DETAIL);
    const { isPartYearCopy, PART_YEAR_BALANCE_COLUMNS } = await import(PART_YEAR);
    const { normalizeCompanyNameForMatching } = await import(NAMES);
    const rows = await listRows('LISTED');
    const thisYear = new Date(Date.now() + 5.5 * 3_600_000).getUTCFullYear();
    // One year further back than the oldest listing, for an issue that opened in December.
    const oldest = Math.min(thisYear, ...rows.flatMap((r) => (r.openDate ? [Number(r.openDate.slice(0, 4))] : []))) - 1;
    const pause = () => new Promise((done) => setTimeout(done, PART_YEAR_PAUSE_MS));
    const pages = [];
    for (let year = thisYear; year >= oldest; year -= 1) {
      pages.push(...(await readChittorgarhYear(year)));
      await pause();
    }
    return await countPartYearCopies({
      rows,
      pages,
      normalize: normalizeCompanyNameForMatching,
      getPage: (slug) => getJson(`/api/ipos/${slug}`),
      readTable: async (url) => readChittorgarhFinancialPeriods(await fetchChittorgarhDetailHtml(url)),
      isCopy: isPartYearCopy,
      columns: Object.keys(PART_YEAR_BALANCE_COLUMNS),
      day: Math.floor(Date.now() / 86_400_000),
      cycleDays,
      pause,
    });
  } catch (err) {
    return { problem: String(err?.message ?? err).split('\n')[0] };
  }
}

async function measureSite() {
  try {
    const { buildChittorgarhFetcher, ChittorgarhFieldFetcherState, CHITTORGARH_SERVEABLE_FIELDS } = await import(FETCHER);
    const pages = [];
    for (const status of LIVE) {
      for (const row of await listRows(status)) pages.push(await getJson(`/api/ipos/${row.slug}`));
    }
    const byId = new Map(pages.map((p) => [p.ipo.id, p.ipo]));
    const state = new ChittorgarhFieldFetcherState();
    const deps = { ipoRepository: { findById: async (id) => byId.get(id) ?? null }, isChittorgarhCapable: () => true };
    const ask = buildChittorgarhFetcher(deps, state);
    const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const tiles = await measureValuationTiles(pages, (slug) => getText(`/ipos/${slug}`), today);
    const chittorgarh = await countBlankButPrinted(pages, [...CHITTORGARH_SERVEABLE_FIELDS], ask);
    return { chittorgarh, tiles, partYear: await measurePartYear() };
  } catch (err) {
    const problem = String(err?.message ?? err).split('\n')[0];
    return { chittorgarh: { problem }, tiles: { problem, mismatches: [] }, partYear: { problem } };
  }
}

/** Current IPOs whose re-read was already waiting in the earlier daily list (OD-317). */
export function overdueRereads(latest, previous) {
  const before = new Set(previous.filter((e) => e.kind === 'reread').map(keyOf));
  return latest.filter((e) => e.kind === 'reread' && before.has(keyOf(e)));
}

const ist = (iso) => `${new Date(Date.parse(iso) + 5.5 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')} IST`;

/** `lists`: production runs, newest first, each `{ at, log }`. */
export function report(lists, { now = new Date(), maxAgeHours = MAX_AGE_HOURS } = {}) {
  const [newest, ...older] = lists;
  if (!newest) return { code: 1, found: null, text: 'DOCUMENT GAPS NOT CHECKED: list missing: no scheduled run has finished' };
  const latest = parseList(newest.log);
  if (latest.problem) return { code: 1, found: null, text: `DOCUMENT GAPS NOT CHECKED: list missing in the run of ${ist(newest.at)}: ${latest.problem}` };
  const age = (now.getTime() - Date.parse(newest.at)) / 3_600_000;
  const old = !(age <= maxAgeHours);
  const head = [];
  if (old) head.push(`DOCUMENT GAPS LIST IS OLD: the newest is from ${ist(newest.at)}, ${Math.round(age)} h ago; today's run did not finish`);

  let previous = null;
  for (const run of older) {
    const parsed = parseList(run.log);
    if (!parsed.problem) { previous = { at: run.at, entries: parsed.entries }; break; }
  }
  const found = newOrGrown(latest.entries, previous?.entries ?? []);
  const against = previous ? `since the list of ${ist(previous.at)}` : 'no earlier list to compare, so all are shown';
  head.push(`DOCUMENT GAPS: ${found.length} new or grown, list of ${ist(newest.at)}, ${against}`);
  const lines = found.slice(0, MAX_LINES).map((e) => {
    const grown = e.was ? ` (was ${e.was}, now ${e.count})` : '';
    return `${e.slug} (${e.status}) ${e.kind} ${e.field}${grown}: ${e.detail}`;
  });
  if (found.length > MAX_LINES) lines.push(`(${found.length - MAX_LINES} more not shown)`);
  const overdue = overdueRereads(latest.entries, previous?.entries ?? []);
  if (overdue.length) {
    head.push(`OVERDUE RE-READS: ${overdue.length}, waiting since the earlier list or before`);
    head.push(...overdue.map((e) => `${e.slug} (${e.status}) ${e.field}: ${e.detail}`));
  }
  return { code: old ? 1 : 0, found: found.length, overdue: overdue.length, text: [...head, ...lines].join('\n') };
}

function fetchLists() {
  const gh = (path) => execFileSync('gh', ['api', `repos/${REPO}/${path}`], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  // Scheduled runs always read production; a run started by hand may have read staging.
  const { workflow_runs: runs } = JSON.parse(gh(`actions/workflows/${WORKFLOW}/runs?event=schedule&status=completed&per_page=7`));
  const lists = [];
  for (const run of runs) {
    let log = '';
    try {
      const [job] = JSON.parse(gh(`actions/runs/${run.id}/jobs`)).jobs;
      if (job) log = gh(`actions/jobs/${job.id}/logs`);
    } catch (err) {
      log = `REFUSED: the log of run ${run.id} could not be read: ${String(err.stderr || err.message).split('\n')[0]}`;
    }
    lists.push({ at: run.created_at, log });
    if (lists.length > 1 && !parseList(log).problem) break;
  }
  return lists;
}

function main(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i += 2) opt[argv[i].replace(/^--/, '')] = argv[i + 1];
  const now = opt.now ? new Date(opt.now) : new Date();
  let lists;
  try {
    lists = opt.latest
      ? [{ at: opt['latest-at'] ?? now.toISOString(), log: readFileSync(opt.latest, 'utf8') },
        ...(opt.previous ? [{ at: opt['previous-at'] ?? opt['latest-at'] ?? now.toISOString(), log: readFileSync(opt.previous, 'utf8') }] : [])]
      : fetchLists();
  } catch (err) {
    return { code: 1, found: null, text: `DOCUMENT GAPS NOT CHECKED: ${String(err.stderr || err.message).split('\n')[0]}` };
  }
  return report(lists, { now, maxAgeHours: Number(opt['max-age-hours'] ?? MAX_AGE_HOURS) });
}

async function run(argv) {
  // Every listed IPO in one go, for a dry run after a change to the check.
  if (argv.includes('--part-year-all')) {
    const partYear = await measurePartYear({ cycleDays: 1 });
    console.log([partYearLine(partYear), ...(partYear.copies ?? []), ...(partYear.unread ?? [])].join('\n'));
    return partYear.problem || partYear.copies.length ? 1 : 0;
  }
  const daily = argv.includes('--chittorgarh');
  const gaps = main(argv.filter((a) => a !== '--chittorgarh'));
  if (!daily) {
    console.log(gaps.text);
    return gaps.code;
  }
  const { chittorgarh, tiles, partYear } = await measureSite();
  const line = dailyLine(gaps, chittorgarh, tiles, partYear);
  console.log([line, ...tiles.mismatches, ...(partYear.copies ?? []), ...(partYear.unread ?? []), gaps.text].join('\n'));
  return line.startsWith('PASS') ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await run(process.argv.slice(2));
