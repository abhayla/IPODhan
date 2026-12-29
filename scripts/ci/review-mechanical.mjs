// Mechanical review facts (rule .claude/rules/independent-review.md R3: mechanical items never use an Opus round).
// Pure functions plus a tiny CLI so a script or a Haiku run reads them; a reviewer only cites the output.
// Builtins only.
// `dispatch <n> --row=<file>` is the paperwork gate before any AI review (row E-paperwork-before-review): the reviewer
// runs it first and returns NOT DISPATCHABLE, never a BLOCK record, when it fails.
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { paperworkErrors, parseBody, waivedValues } from './require-review-lines.mjs';
import { RANK, classifyFiles } from './review-tiers.mjs';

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
  const latest = latestPerName(allRuns);
  // A matrix job cancelled before it expands keeps the literal "${{ ... }}" in its name, so no later run supersedes it.
  const expanded = (c) => c.name.includes('${{') && c.conclusion === 'cancelled'
    && latest.some((o) => !o.name.includes('${{') && o.name.startsWith(c.name.split('${{')[0]) && o.conclusion === 'success');
  const checkRuns = latest.filter((c) => !expanded(c));
  const bad = [];
  // A conflicting PR gets no checks at all (CLAUDE.md CI traps): zero runs is a failure, not a pass.
  if (checkRuns.length === 0) bad.push('no check runs at all: rebase or merge main, then re-read');
  const seen = new Set();
  for (const c of checkRuns) {
    seen.add(c.name);
    if (draft && c.name === DRAFT_EXPECTED_RED) continue;
    // pr-gate.yml skips this job only on a draft, and a skipped job reads as success on GitHub: nothing was tested.
    if (c.name === PR_GATE_CHECK && c.conclusion === 'skipped') {
      bad.push(`${c.name}: not run (skipped on a draft; mark the PR ready and wait for PR Gate)`);
      continue;
    }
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

// Row E-live-values-before-review (D179): a change that reads or saves values shows scripts/ci/live-value-check.py
// passed on this exact head. PR 2290 wrote 200.00 cr over Travelstack's right 198.71 cr and only the release proof saw it.
const READ_SAVE_PATH = /^(scraper\/src\/|scraper\/scripts\/persist-filing\.ts$|scraper\/scripts\/(?:.*\/)?(?!test_)[^/]+\.py$|packages\/shared\/src\/)/;

export function liveValueErrors({ lines, filenames, headSha, body }) {
  if (!filenames.some((f) => READ_SAVE_PATH.test(f) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(f))) return [];
  const l = lines['live values'];
  if (!l || l.bad !== undefined) {
    return ["this PR touches the read or save path: run scripts/ci/live-value-check.py and carry its line 'Live values: PASS @ <head sha>' (or 'WAIVED @ <sha> - <N> values, <reason> coordinator (owner) <IST time>')"];
  }
  if (!headSha.toLowerCase().startsWith(l.sha)) return [`Live values sha ${l.sha} is not the head ${headSha.slice(0, 12)}: run the check again`];
  if (!l.waived) return [];
  const { needed, given } = waivedValues(body, headSha);
  if (needed === null) return ["a Live values waiver needs the script's line 'Live values run: @ <head sha> <N> values need a waiver' for this head"];
  return needed === l.values && given === needed
    ? []
    : [`Live values: the run needs ${needed} values waived, the waiver says ${l.values} and carries ${given} 'Live value waived @ <sha>: <value> :: <evidence> coordinator (owner) HH:MM IST' lines: one per value`];
}

// The review line itself cannot exist before the review, so the gate that asks for it is never read here.
export const GATE_CHECK = DRAFT_EXPECTED_RED;

// row is the tracker row document (db_get), either flat or under `data`; GitHub cannot read the tracker.
export function paperworkReading({ pr, filenames, computed, row, checkRuns, statuses, required }) {
  if (computed.rank === 0) return { review: false, why: 'exempt: docs only, no review to dispatch', bad: [] };
  if (computed.scriptOnly) return { review: false, why: `script-only: no AI review; carry 'Review: SCRIPT @ ${pr.head.sha.slice(0, 12)}' once CI is green`, bad: [] };
  const bad = [];
  const { lines, error, errors = [] } = parseBody(pr.body);
  if (error) bad.push(error);
  bad.push(...errors);
  const tier = lines['review tier'];
  if (!tier || tier.bad !== undefined) bad.push("missing line 'Review tier: 1 | 2'");
  else if (RANK[tier.tier] < computed.rank) bad.push(`declared tier ${tier.tier} is less strict than the computed tier ${computed.tier}`);
  const id = lines['tracker row'];
  if (!id || id.bad !== undefined) bad.push("missing line 'Tracker row: <ID>'");
  const fields = row?.data ?? row;
  if (!fields) bad.push('tracker row not read: pass --row=<file holding the db_get result>');
  else {
    if (fields.id && id?.row && String(fields.id).toUpperCase() !== id.row) bad.push(`row file is ${fields.id}, the PR body says ${id.row}`);
    if (!String(fields.author_model ?? '').trim()) bad.push('tracker row has no author_model');
  }
  bad.push(...paperworkErrors({ body: pr.body, title: pr.title, filenames, createdAt: pr.created_at }, computed));
  bad.push(...liveValueErrors({ lines, filenames, headSha: pr.head.sha, body: pr.body }));
  if (pr.mergeable === false) bad.push('merge conflict: merge main into the branch');
  else if (pr.mergeable !== true) bad.push('GitHub has not worked out whether the PR conflicts: run again');
  const own = (checks) => checks.filter((c) => c !== GATE_CHECK);
  bad.push(...ciReading(checkRuns.filter((c) => c.name !== GATE_CHECK), own(required)).bad, ...statusReading(statuses).bad);
  return { review: true, bad };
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
// (UTC on a runner, IST on a PC), so the same text passed a time gate on one and failed it on the other. A zoneless,
// date-only or non-ISO value is unmeasured, never guessed (the rule's times are IST, but the script does not assume it).
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;
export function parseZoned(v) {
  if (typeof v !== 'string' || !ISO_WITH_ZONE.test(v.trim())) return NaN;
  return Date.parse(v.trim().replace(' ', 'T'));
}

// D260 (29 Dec 2026): the release review has no minimum gap before the cut, and no HOTFIX skip of this check. What protects the release is a result: the GO is on the
// exact candidate sha, it was recorded after the last staging proof and audit finished, and no blocker is open.
// Every input must be stated; a missing one is unmeasured and fails.
export function goTiming({ candidate, goSha, goAt, proofDone, auditDone, blockers }) {
  if (!/^[0-9a-f]{40}$/i.test(candidate ?? '')) return { ok: false, why: 'unmeasured: --candidate must be the full 40-hex sha' };
  if ((goSha ?? '').length < 12 || !shaMatches(goSha, candidate)) {
    return { ok: false, why: `the GO is on ${goSha || 'no sha'}, not on the candidate ${candidate.slice(0, 12)} (12+ hex needed)` };
  }
  const times = { 'go-at': parseZoned(goAt), 'proof-done': parseZoned(proofDone), 'audit-done': parseZoned(auditDone) };
  const unread = Object.keys(times).filter((k) => Number.isNaN(times[k]));
  if (unread.length) return { ok: false, why: `unmeasured: ${unread.join(', ')} missing or has no zone (need Z or an offset such as +05:30)` };
  if (times['go-at'] <= times['proof-done']) return { ok: false, why: 'the GO was recorded before the last staging proof finished: run the closing review again' };
  if (times['go-at'] <= times['audit-done']) return { ok: false, why: 'the GO was recorded before the last audit finished: run the closing review again' };
  if (blockers !== 'none') return { ok: false, why: blockers ? `open blocker(s): ${blockers}` : "unmeasured: --blockers must be 'none' or the open finding ids" };
  return { ok: true, why: 'GO on the candidate sha, after the last proof and audit, no open blocker' };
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
  if (cmd === 'pr' || cmd === 'dispatch') {
    const n = rest[0];
    if (!/^\d+$/.test(n ?? '')) throw new Error(`usage: review-mechanical.mjs ${cmd} <number>`);
    const repo = process.env.REPO || 'abhayla/IPODhan';
    let pr = await gh(`repos/${repo}/pulls/${n}`);
    for (let i = 0; cmd === 'dispatch' && pr.mergeable === null && i < 3; i++) {
      await new Promise((r) => setTimeout(r, 4000));
      pr = await gh(`repos/${repo}/pulls/${n}`);
    }
    const runs = await readAllPages((pg) => gh(`repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100&page=${pg}`), 'check_runs');
    const statuses = await readAllPages((pg) => gh(`repos/${repo}/commits/${pr.head.sha}/status?per_page=100&page=${pg}`), 'statuses');
    const files = await readAllPages((pg) => gh(`repos/${repo}/pulls/${n}/files?per_page=100&page=${pg}`), null);
    const raw = (path, ref) => gh(`repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`)
      .then((c) => Buffer.from(c.content, 'base64').toString(), (e) => { if (/HTTP 404|Not Found/.test(`${e.stderr ?? e.message}`)) return null; throw e; });
    const gateText = await raw('.github/workflows/pr-gate.yml', pr.base.sha);
    const filenames = files.map((f) => f.filename);
    const required = prGateRuns(filenames, prGatePatterns(gateText)) ? REQUIRED_PR_CHECKS : REQUIRED_PR_CHECKS.filter((c) => c !== PR_GATE_CHECK);
    console.log(`HEAD ${pr.head.sha}`);
    if (cmd === 'pr') {
      const bad = [...ciReading(runs, required, { draft: pr.draft === true }).bad, ...statusReading(statuses).bad];
      console.log(bad.length === 0 ? 'CI: all checks green' : `CI: ${bad.join('; ')}`);
      process.exit(bad.length === 0 ? 0 : 1);
    }
    const rowFile = rest.find((x) => x.startsWith('--row='))?.slice(6);
    const row = rowFile ? JSON.parse(await readFile(rowFile, 'utf8')) : null;
    const computed = await classifyFiles(
      files.map((f) => ({ filename: f.filename, previous_filename: f.previous_filename, status: f.status, patch: f.patch })),
      { readBase: (p) => raw(p, pr.base.sha), readHead: (p) => raw(p, pr.head.sha) }, { changedFiles: pr.changed_files },
    );
    const r = paperworkReading({ pr, filenames, computed, row, checkRuns: runs, statuses, required });
    if (!r.review) { console.log(`PAPERWORK: NO REVIEW: ${r.why}`); process.exit(3); }
    console.log(r.bad.length === 0 ? `PAPERWORK: PASS @ ${pr.head.sha.slice(0, 12)} tier ${computed.tier}` : `PAPERWORK: FAIL (NOT DISPATCHABLE, not a review BLOCK): ${r.bad.join('; ')}`);
    process.exit(r.bad.length === 0 ? 0 : 1);
  } else if (cmd === 'timing') {
    const a = Object.fromEntries(rest.map((x) => x.replace(/^--/, '').split('=')));
    const r = goTiming({ candidate: a.candidate, goSha: a['go-sha'], goAt: a['go-at'], proofDone: a['proof-done'], auditDone: a['audit-done'], blockers: a.blockers });
    console.log(`TIMING: ${r.ok ? 'ok' : 'FAIL'}: ${r.why}`);
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'waiver') {
    const ok = waiverOk(rest.join(' '));
    console.log(`WAIVER: ${ok ? 'ok' : 'FAIL: wording is not "WAIVED: <id> <reason> coordinator (owner) <IST time>"'}`);
    process.exit(ok ? 0 : 1);
  } else {
    throw new Error('commands: pr <n> | dispatch <n> --row=<file> | timing --candidate=<sha> --go-sha=<sha> --go-at=<iso+zone> --proof-done=<iso+zone> --audit-done=<iso+zone> --blockers=none|<ids> | waiver <line>');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => { console.error(`::error::${String(e.message).replace(/[\r\n]/g, ' ')}`); process.exit(2); });
}
