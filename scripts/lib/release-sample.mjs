// Five values a release changed on live pages, each with the source stored for it (requirement 14.12).
// Which five is fixed by rule, never chance or AI (D211): spread over IPO types first, then fields.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { diffCells, sameSha, sameValue, SNAPSHOT_META } from './release-values.mjs';

const SITE = 'https://ipodhan.com';
export const SAMPLE_SIZE = 5;
const TYPES = ['mainboard', 'NSE SME', 'BSE SME'];
const TABLES = { ipo: 'ipos', ipoDetails: 'ipo_details', financialData: 'financial_data', ipoFinancials: 'ipo_financials', anchorInvestor: 'anchor_investors', listingPerformance: 'listing_performance' };
const EXCHANGES = ['NSE', 'BSE'];
const NOT_DOCUMENTS = ['CHITTORGARH', 'ADMIN', 'SYSTEM', 'INVESTORGAIN'];

const ipoType = (detail) => {
  if (detail?.ipo?.segment !== 'SME') return 'mainboard';
  return (detail.ipo.listingExchanges ?? []).includes('NSE') ? 'NSE SME' : 'BSE SME';
};

/** Live values that moved since before the release AND that the test site showed with that value under this version
 *  (without the second half an ordinary scraper run on live would read as the release's doing), plus every value that
 *  went blank on live, shown by the test site or not: a blank is looked at whoever caused it. */
export function liveChanges(before, after, shown) {
  const out = [];
  for (const [slug, was] of Object.entries(before)) {
    const is = after[slug];
    if (slug === SNAPSHOT_META || !was || !is) continue;
    for (const c of diffCells(was, is, { sameSite: true })) {
      if (c.change !== 'blanked' && !shown.some((s) => s.slug === slug && s.key === c.key && sameValue(s.after, c.after))) continue;
      out.push({ slug, type: ipoType(is), key: c.key, before: c.before, after: c.after });
    }
  }
  return out;
}

/** IPOs read before the release and not read on live now: nothing can be said about their values. */
export const notCompared = (before, after) => Object.keys(before).filter((slug) => slug !== SNAPSHOT_META && before[slug] && !after[slug]).sort();

const IST = 330 * 60_000;
const istText = (iso) => new Date(Date.parse(iso) + IST).toISOString().slice(0, 16).replace('T', ' ');

/**
 * IST start of the first data job after the deploy that finished ok AND did the slot's work, from
 * run-records-readings.yml (part=db); null when none. A wake between the slots records job:data ok too and reads
 * nothing: only the wake whose own discovery step ran ok, and was not just a re-read, counts.
 */
export function firstDataRunAfter(log, deployedAt) {
  const runs = [...String(log).matchAll(/RUN (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) (\S+) (\S+) (\d+) ?([^\r\n]*)/g)]
    .map(([, at, step, status, ms, reason]) => ({ at, t: Date.parse(`${at.replace(' ', 'T')}+05:30`), step, status, ms: Number(ms), reason }));
  const read = runs.filter((r) => r.step === 'primarySourceDiscovery' && r.status === 'ok' && !r.reason.startsWith('re-read drain:'));
  // The discovery row is written inside its own data job, so its time falls within that job (a minute's slack for rounding).
  const slot = runs.filter((r) => r.step === 'job:data' && r.status === 'ok' && r.t > Date.parse(deployedAt) && read.some((d) => d.t >= r.t && d.t <= r.t + r.ms + 60_000))
    .sort((a, b) => a.t - b.t)[0];
  return slot?.at ?? null;
}

const dated = (v) => /^\d{4}-\d\d-\d\d(T|$)/.test(String(v));
const parsed = (v) => {
  if (typeof v !== 'string' || !/^[[{]/.test(v)) return v;
  try { return JSON.parse(v); } catch { return v; }
};
const holds = (receipt, value) => (dated(receipt) && dated(value) ? String(receipt).slice(0, 10) === String(value).slice(0, 10) : sameValue(parsed(receipt), value));

const address = (key) => {
  const [, block, field] = key.match(/^(\w+)\.(\w+)$/) ?? [];
  return TABLES[block] ? { table: TABLES[block], field } : null;
};

/** 'RHP page 12', 'exchange NSE', or null when no document page or exchange is stored for this very value. */
export function sourceOf(change, stored) {
  const at = address(change.key);
  const from = at && stored?.sources?.[`${at.table}.${at.field}`];
  if (!from) return null;
  if (EXCHANGES.includes(from.source)) return `exchange ${from.source}`;
  if (NOT_DOCUMENTS.includes(from.source)) return null;
  const receipt = stored.receipts.find((r) => r.table_name === at.table && r.field_name === at.field && !r.row_key && r.page !== null && r.page !== undefined
    && (!from.sha || from.sha.startsWith(r.sha)) && holds(r.value, change.after));
  return receipt ? `${receipt.type} page ${receipt.page}` : null;
}

/** The job log of provenance-readings.yml (tables=all): the winning source per field and the document receipts. */
export function parseStoredSources(log) {
  const out = {};
  let cur = null;
  for (const raw of String(log).split('\n')) {
    const line = raw.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /, '').replace(/\r$/, '');
    const head = line.match(/^===== ([a-z0-9-]+) =====$/);
    if (head) { cur = out[head[1]] = { sources: {}, receipts: [] }; continue; }
    if (!cur) continue;
    if (line.startsWith('  receipt {')) { cur.receipts.push(JSON.parse(line.slice(10))); continue; }
    const row = line.match(/^ {2}(\w+\.\w+) source=(\S+) .*? lineage=(.*?) witnesses=/);
    if (!row) continue;
    const lineage = row[3].startsWith('{') ? parsed(row[3]) : {};
    cur.sources[row[1]] = { source: row[2], docType: lineage.docType, sha: lineage.sourceSha };
  }
  return out;
}

const order = (a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || a.key.localeCompare(b.key) || a.slug.localeCompare(b.slug);

export function pickSample(changes, stored, size = SAMPLE_SIZE) {
  const blanked = changes.filter((c) => c.after === null).sort(order);
  const sourced = changes.filter((c) => c.after !== null).map((c) => ({ ...c, source: sourceOf(c, stored[c.slug]) })).sort(order);
  const left = sourced.filter((c) => c.source);
  const picked = [];
  const used = (field, value) => picked.filter((p) => p[field] === value).length;
  while (picked.length < size && left.length) {
    const rank = (c) => [used('type', c.type), used('key', c.key), used('slug', c.slug)];
    const best = left.reduce((a, b) => {
      const [x, y] = [rank(a), rank(b)];
      const first = x.findIndex((n, i) => n !== y[i]);
      return first >= 0 && y[first] < x[first] ? b : a;
    });
    picked.push(...left.splice(left.indexOf(best), 1));
  }
  return { picked, changed: changes.length - blanked.length, recorded: sourced.filter((c) => c.source).length, unrecorded: sourced.filter((c) => !c.source), blanked };
}

const cell = (v) => (v === null ? '(blank)' : (typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 80));
const listed = (rows, line, max = 20) => [...rows.slice(0, max).map(line), ...(rows.length > max ? [`- and ${rows.length - max} more`] : [])];

const changeLine = (c) => `- ${c.slug} ${c.key}: ${cell(c.before)} -> ${cell(c.after)} (${SITE}/ipos/${c.slug})`;

export function renderSample({ picked, changed, recorded, unrecorded, blanked }, size = SAMPLE_SIZE, unread = []) {
  const line = changeLine;
  const out = [];
  if (blanked.length) out.push(`## Went blank: look now (${blanked.length})`, '', ...listed(blanked, line), '');
  if (unread.length) out.push(`Not compared, not read on live: ${unread.join(', ')}`, '');
  out.push('## Values this release changed on live pages');
  if (!changed) out.push('', blanked.length || unread.length ? 'No new value to sample; see above.' : 'no value changed');
  else if (changed < size && recorded === changed) out.push('', `Only ${changed} values changed; all are below.`);
  else if (picked.length < size) out.push('', `Only ${picked.length} changed values have a recorded source (${changed} changed).`);
  if (picked.length) {
    out.push('', '| IPO type | IPO | Field | Old | New | Source | Page |', '|---|---|---|---|---|---|---|',
      ...picked.map((p) => `| ${p.type} | ${p.slug} | ${p.key} | ${cell(p.before)} | ${cell(p.after)} | ${p.source} | ${SITE}/ipos/${p.slug} |`));
  }
  if (unrecorded.length) out.push('', `## Source not recorded (${unrecorded.length})`, '', ...listed(unrecorded, line));
  return `${out.join('\n')}\n`;
}

/**
 * After the live deploy: the page check decides go back or not, then the sample. dir is the --out folder of the
 * release's stage 2 run. deps: served(), pageCheck() -> {conclusion, url}, dataRun() -> {deployedAt, finished},
 * snapshot(), readSources(slugs).
 * Exit 0 = passed, 1 = page check failed (go back), 2 = no result (page check not run, too early, values not read),
 * 3 = values went blank (look now).
 */
export async function afterLive(dir, deps) {
  const json = (path) => {
    if (!existsSync(join(dir, path))) throw new Error(`input missing: ${join(dir, path)} (--after-live takes the --out folder of the stage 2 run that ran the value check)`);
    return JSON.parse(readFileSync(join(dir, path), 'utf8'));
  };
  const { candidate, prodSha } = json('checks.json');
  const before = json('values/prod.json');
  const report = json('values/release-values.json');
  const served = await deps.served();
  if (!sameSha(served, candidate)) throw new Error(`${candidate.slice(0, 12)} is not live: ${SITE} serves ${served}`);

  const page = await deps.pageCheck().catch((error) => ({ conclusion: null, url: error.message }));
  const out = [`# After going live: ${candidate.slice(0, 12)}`, ''];
  if (page.conclusion === 'success') out.push(`Page check PASSED: ${page.url}`);
  else if (page.conclusion === 'failure') out.push(`Page check FAILED: GO BACK to ${prodSha} (the version live before this release). ${page.url}`);
  else out.push(`Page check NOT RUN, which is not a pass: run it again. ${page.url}`);
  let exit = { success: 0, failure: 1 }[page.conclusion] ?? 2;

  const write = () => {
    const text = out.join('\n');
    writeFileSync(join(dir, 'after-live.md'), text);
    return { exit, text };
  };
  let found = [];
  try {
    const data = await deps.dataRun();
    if (!data.finished) {
      out.push('', `TOO EARLY: run again after a live data run that started after ${istText(data.deployedAt)} IST has finished. No values are given before that.`, '');
      exit ||= 2;
      return write();
    }
    // Subscription moves all day while an IPO is open, so the difference from live says nothing about the release there.
    const shown = [...(report.deploy?.rows ?? []), ...(report.rows ?? []).filter((r) => r.change !== 'same' && !r.key.startsWith('subscription.'))];
    const after = await deps.snapshot();
    const changes = liveChanges(before, after, shown);
    const unreadLive = notCompared(before, after);
    // A blank is written and fails the step even if reading the stored sources then fails.
    const blanks = pickSample(changes.filter((c) => c.after === null), {}).blanked;
    if (blanks.length && exit !== 1) exit = 3;
    found = blanks;
    const slugs = [...new Set(changes.filter((c) => c.after !== null && address(c.key)).map((c) => c.slug))];
    const stored = slugs.length ? await deps.readSources(slugs) : {};
    const unread = slugs.filter((s) => !stored[s]);
    if (unread.length) throw new Error(`stored sources not read for ${unread.join(', ')}`);
    const sample = pickSample(changes, stored);
    out.push('', renderSample(sample, SAMPLE_SIZE, unreadLive));
    if (unreadLive.length) exit ||= 2;

  } catch (error) {
    if (!out.some((l) => l.includes('## Went blank')) && found.length) out.push('', `## Went blank: look now (${found.length})`, '', ...listed(found, changeLine));
    out.push('', `The five values NOT WRITTEN: ${error.message}. Run --after-live again.`, '');
    exit ||= 2;
  }
  return write();
}
