// Mechanical review facts (rule .claude/rules/independent-review.md R3: mechanical items never use an Opus round).
// Pure functions plus a tiny CLI so a script or a Haiku run reads them; a reviewer only cites the output.
// Builtins only.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

export const CUT_GAP_MS = 2 * 60 * 60 * 1000;

// CI reading: names every check that is not green; a bare count is never printed (signal-ownership R1).
export function latestPerName(checkRuns) {
  const latest = new Map();
  for (const c of checkRuns) {
    const prev = latest.get(c.name);
    const key = (r) => `${r.started_at ?? ''}|${String(r.id ?? '').padStart(20, '0')}`;
    if (!prev || key(c) > key(prev)) latest.set(c.name, c);
  }
  return [...latest.values()];
}

// Only the newest run of each check counts: a run cancelled by a newer push or re-run is superseded, not a failure.
// A live draft fails Review lines on purpose (row B24: a skip would count as a pass), so on a draft that one
// check is expected red and never makes a review undispatchable; every other check is read as before.
export const DRAFT_EXPECTED_RED = 'Review lines';
export function ciReading(allRuns, required = [], { draft = false } = {}) {
  const checkRuns = latestPerName(allRuns);
  const bad = [];
  // A conflicting PR gets no checks at all (CLAUDE.md CI traps): zero runs is a failure, not a pass.
  if (checkRuns.length === 0) bad.push('no check runs at all: rebase or merge main, then re-read');
  const seen = new Set();
  for (const c of checkRuns) {
    seen.add(c.name);
    if (draft && c.name === DRAFT_EXPECTED_RED) continue;
    const ok = c.status === 'completed' && ['success', 'skipped', 'neutral'].includes(c.conclusion);
    if (!ok) bad.push(`${c.name}: ${c.status === 'completed' ? c.conclusion : c.status}`);
  }
  for (const r of required) if (!seen.has(r) && !(draft && r === DRAFT_EXPECTED_RED)) bad.push(`${r}: MISSING`);
  return { ok: bad.length === 0, bad };
}

// Checks every non-draft PR into main must show (pr-gate.yml, review-gate.yml). A workflow that never started
// (path filter, conflict, startup failure) leaves no check run, so absence is named here, never read as green (B40 W4).
export const REQUIRED_PR_CHECKS = ['Lint, Type-check & Unit Tests', 'Scan PR added lines for credentials'];
export const PR_GATE_CHECK = REQUIRED_PR_CHECKS[0];

// pr-gate.yml skips a PR whose files are all excluded by its `paths` list (docs-only, root *.md); there its check is
// legitimately absent. Same semantics as GitHub: later patterns win, `!` negates, a PR runs if any file ends included.
export function globToRegExp(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    if (g.startsWith('**/', i)) { re += '(?:.*/)?'; i += 2; }
    else if (g.startsWith('**', i)) { re += '.*'; i += 1; }
    else if (g[i] === '*') re += '[^/]*';
    else re += g[i].replace(/[.+^${}()|[\]\\?]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
export function prGateRuns(files, patterns) {
  return files.some((f) => {
    let included = false;
    for (const p of patterns) {
      const neg = p.startsWith('!');
      if (globToRegExp(neg ? p.slice(1) : p).test(f)) included = !neg;
    }
    return included;
  });
}
export function prGatePatterns(workflowText) {
  const m = workflowText.match(/pull_request:[\s\S]*?\n\s+paths:\n((?:\s+- '[^\n]*'\n)+)/);
  if (!m) throw new Error('cannot read the pull_request paths list from pr-gate.yml');
  return [...m[1].matchAll(/- '([^']*)'/g)].map((x) => x[1]);
}

// Legacy commit statuses (the combined-status API) are not check runs; a pending or failed one is not green either.
export function statusReading(statuses = []) {
  const bad = [];
  for (const st of statuses) if (st.state !== 'success') bad.push(`status ${st.context}: ${st.state}`);
  return { ok: bad.length === 0, bad };
}

// check-runs and statuses are paged (100 max per page); a PR with more must not read as green from page 1 alone.
export async function readAllPages(fetchPage, key, perPage = 100, maxPages = 20) {
  const all = [];
  for (let page = 1; page <= maxPages; page++) {
    const body = await fetchPage(page);
    const items = (key === null ? body : body[key]) ?? [];
    all.push(...items);
    if (items.length < perPage) return all;
  }
  throw new Error(`more than ${maxPages * perPage} ${key}: refusing to read a partial list`);
}

// A pinned sha is a prefix (7+ hex) of the live head sha.
export function shaMatches(pinned, head) {
  return /^[0-9a-f]{7,40}$/i.test(pinned ?? '') && String(head ?? '').toLowerCase().startsWith(pinned.toLowerCase());
}

// B39: an ISO time MUST carry Z or a +hh:mm / -hh:mm offset. Date.parse reads a zoneless time in the host's zone
// (UTC on a runner, IST on a PC), so the same text passed the 2 h gate on one and failed it on the other. A zoneless,
// date-only or non-ISO value is unmeasured, never guessed (the rule's times are IST, but the script does not assume it).
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;
export function parseZoned(v) {
  if (typeof v !== 'string' || !ISO_WITH_ZONE.test(v.trim())) return NaN;
  return Date.parse(v.trim().replace(' ', 'T'));
}

// OD-200 timing: the release review starts at least 2 h before the cut, unless the row carries a HOTFIX claim.
export function cutTiming({ started, plannedCut, branchCreated, hotfix = false }) {
  if (hotfix) return { ok: true, why: 'HOTFIX claim on the row' };
  const zoneHint = 'need an explicit zone: Z or an offset such as +05:30';
  const s = parseZoned(started);
  if (Number.isNaN(s)) return { ok: false, why: `unmeasured: started time missing or has no zone (${zoneHint})` };
  const cuts = [plannedCut, branchCreated].filter(Boolean).map(parseZoned);
  if (cuts.length === 0 || cuts.some(Number.isNaN)) return { ok: false, why: `unmeasured: planned_cut or branch time missing or has no zone (${zoneHint})` };
  const worst = Math.min(...cuts);
  return worst - s >= CUT_GAP_MS
    ? { ok: true, why: `review started ${Math.round((worst - s) / 60000)} min before the cut` }
    : { ok: false, why: `BLOCK: cut before review (${Math.round((worst - s) / 60000)} min, need 120)` };
}

// R5 waiver wording: WAIVED: <finding id> <reason> coordinator (owner) <IST time>
export function waiverOk(line) {
  return /^WAIVED:\s+\S+\s+.{5,}\s+coordinator \(owner\)\s+\d{1,2}:\d{2}\s*IST\b/.test(String(line ?? '').trim());
}

const execFileAsync = promisify(execFile);
async function gh(path) {
  const { stdout } = await execFileAsync('gh', ['api', path], { maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'pr') {
    const n = rest[0];
    if (!/^\d+$/.test(n ?? '')) throw new Error('usage: review-mechanical.mjs pr <number>');
    const repo = process.env.REPO || 'abhayla/IPODhan';
    const pr = await gh(`repos/${repo}/pulls/${n}`);
    const runs = await readAllPages((pg) => gh(`repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100&page=${pg}`), 'check_runs');
    const statuses = await readAllPages((pg) => gh(`repos/${repo}/commits/${pr.head.sha}/status?per_page=100&page=${pg}`), 'statuses');
    const files = await readAllPages((pg) => gh(`repos/${repo}/pulls/${n}/files?per_page=100&page=${pg}`), null);
    const gateText = (await gh(`repos/${repo}/contents/.github/workflows/pr-gate.yml?ref=${pr.base.sha}`).then((c) => Buffer.from(c.content, 'base64').toString()));
    const gateApplies = prGateRuns(files.map((f) => f.filename), prGatePatterns(gateText));
    const r = ciReading(runs, gateApplies ? REQUIRED_PR_CHECKS : REQUIRED_PR_CHECKS.filter((c) => c !== PR_GATE_CHECK), { draft: pr.draft === true });
    const st = statusReading(statuses);
    const bad = [...r.bad, ...st.bad];
    console.log(`HEAD ${pr.head.sha}`);
    console.log(bad.length === 0 ? 'CI: all checks green' : `CI: ${bad.join('; ')}`);
    process.exit(bad.length === 0 ? 0 : 1);
  } else if (cmd === 'timing') {
    const a = Object.fromEntries(rest.map((x) => x.replace(/^--/, '').split('=')));
    const r = cutTiming({ started: a.started, plannedCut: a.cut, branchCreated: a.branch, hotfix: a.hotfix === 'true' });
    console.log(`TIMING: ${r.ok ? 'ok' : 'FAIL'}: ${r.why}`);
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'waiver') {
    const ok = waiverOk(rest.join(' '));
    console.log(`WAIVER: ${ok ? 'ok' : 'FAIL: wording is not "WAIVED: <id> <reason> coordinator (owner) <IST time>"'}`);
    process.exit(ok ? 0 : 1);
  } else {
    throw new Error('commands: pr <n> | timing --started=<iso+zone> --cut=<iso+zone> [--branch=<iso+zone>] [--hotfix=true] | waiver <line>');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => { console.error(`::error::${String(e.message).replace(/[\r\n]/g, ' ')}`); process.exit(2); });
}
