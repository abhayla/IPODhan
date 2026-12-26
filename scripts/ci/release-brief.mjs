#!/usr/bin/env node
// The release brief: every check a release needs, run for one candidate sha, written as one short page that ends
// in GO-READY or names the exact failing check. The release review (REL) reads this and nothing else.
// It runs the existing gates and audits; it judges nothing they do not, and it never deploys.
//
//   GH_TOKEN=... node scripts/ci/release-brief.mjs --candidate <sha> [--ref <branch at that sha>] [--prod-sha <sha>]
//       [--shadow] [--since <iso>] [--out dir] --reviews <file> [--reviews <file> ...]
// It starts one staging data run and one full test run on the candidate (D163) and waits for both.
// --reviews the tracker's review records, exported by the thread that runs the release (release-reviews.mjs).
//           Without them, or with an export older than a day, the review check fails.
// --shadow  runs beside a release and changes nothing: it starts no workflow. The pre-flight, comparison and audit
//           checks read the runs already made since --since (default: the candidate's commit time); audit:prod and
//           the value check only read the public sites. Its verdict says "would be", for comparison with the release.
// Exit 0 = GO-READY, 1 = NOT-READY, 2 = the brief could not be built.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { findPassingPreflight } from '../deploy/preflight-gate.mjs';
import { assertUnitsListed, attributeFiles, closedPullsSince, isAncestor, isExemptBody, isReverted, overlaps, prOfSubject, pullsInRelease, readCommits, releaseShas, releaseSinceIso } from './release-overlap.mjs';
import { exportProblem, groupMembers, newestRecord, readReviews, reviewOf } from './release-reviews.mjs';

const REPO = process.env.GITHUB_REPOSITORY || 'abhayla/IPODhan';
const DATA_RUN_WAIT_MIN = 150;
const PROD = 'https://ipodhan.com';
const STAGING = 'https://staging.ipodhan.com';

// ---- pure parts ----

export const check = (name, status, lines = []) => ({ name, status, lines });

export function verdict(checks) {
  const failed = checks.filter((c) => c.status === 'FAIL' || c.status === 'NOT RUN');
  return { ready: failed.length === 0 && checks.length > 0, failed: failed.map((c) => c.name) };
}

export const isDocPath = (f) => f.endsWith('.md') || f.startsWith('docs/');
export const isTestPath = (f) => /(^|\/)(tests?|__tests__|fixtures)\//.test(f) || /\.test\.[cm]?[jt]sx?$/.test(f) || /(^|\/)test_[^/]+\.py$/.test(f);

/** Failed check name -> detail, from audit-prod output. */
export function auditProdFailures(text) {
  const out = new Map();
  for (const m of text.matchAll(/^\[FAIL\] (.+?)(?: — (.*))?$/gm)) out.set(m[1], m[2] ?? '');
  return out;
}

/** How big a failure is: the first count its detail states, so 3 rows and 90 rows are not the same failure. */
export const failureSize = (value) => (typeof value === 'number' ? value : Number(/\d+/.exec(value ?? '')?.[0] ?? 0));

/**
 * The two audits of an audit-readings job log, each with its exit code and failed checks (name -> violations).
 * null = the run did not finish that audit.
 */
export function auditReadings(log) {
  const clean = log.replace(/\u001b\[[0-9;]*m/g, '');
  const out = { coverage: null, substance: null };
  let from = 0;
  for (const [key, marker] of [['coverage', /AUDIT_COVERAGE_EXIT=(\d+)/], ['substance', /AUDIT_SUBSTANCE_EXIT=(\d+)/]]) {
    const end = marker.exec(clean.slice(from));
    if (!end) return out;
    const failures = new Map();
    for (const line of clean.slice(from, from + end.index).split('\n')) {
      const m = /\[FAIL\] (.+?)(?:\s+violations: (\d+)|\s+\((?!db=)(.*)\))?\s*$/.exec(line);
      if (!m) continue;
      // What follows a dash is this run's numbers, not the check's name: the two slots must match on the name.
      const [head, ...detail] = m[1].split(' \u2014 ');
      const name = head.replace(/\s*\(db=[^)]*\)/, '').trim();
      // A "9 group(s)" count sits where the pattern above reads it as part of the bracket, so it is read first.
      const groups = /(\d+) group\(s\)/.exec(line)?.[1];
      failures.set(name, Math.max(failures.get(name) ?? 0, Number(groups ?? m[2] ?? failureSize(detail.join(' ') || m[3])) || 1));
    }
    out[key] = { code: Number(end[1]), failures };
    from += end.index + end[0].length;
  }
  return out;
}

/**
 * An audit's exit code is trusted only when its failures explain it: 0 with none, or 1 with some named.
 * Anything else is a crash or an unreadable report, never a pass.
 */
export function auditBroken(code, failures) {
  if (code === 0 && failures.size === 0) return null;
  if (code === 1 && failures.size > 0) return null;
  return `exit ${code} with ${failures.size} failed check(s) read`;
}

/**
 * Staging against production: a failure production also has, no larger, does not come from this release
 * (OD-186 condition 1). A failure new on staging, or larger than on production, does.
 */
export function compareFailures(staging, prod, size = () => 0) {
  const worse = [];
  const shared = [];
  for (const [name, value] of staging) {
    if (!prod.has(name) || size(value) > size(prod.get(name))) worse.push(name);
    else shared.push(name);
  }
  return { worse, shared };
}

/**
 * Whether a comparison or audit log is the run to read: it printed this slot (the step's own output line, not the
 * echoed script text), the staging run judged against production, and, for staging, served the candidate.
 */
export function runMatches(log, { slot, candidate, releaseGate, prodSha }) {
  const printed = new RegExp(`slot=${slot} (?:base=https:\\S+ )?release=(\\S+)`).exec(log);
  if (!printed) return false;
  if (releaseGate && !/RELEASE_GATE: true/.test(log)) return false;
  // The release folder ends in `git rev-parse --short`, whose length varies, so the folder's sha is the prefix.
  const served = /-([0-9a-f]{7,40})$/.exec(printed[1])?.[1];
  if (slot === 'staging') return Boolean(served) && candidate.startsWith(served);
  return !prodSha || (Boolean(served) && prodSha.startsWith(served));
}

export function guardLines(log) {
  return log
    .split('\n')
    .map((l) => l.replace(/^\S+Z /, ''))
    .filter((l) => /^(Against |  (NEW|NEW-IPO|CHANGED|WORSE|NOT-COMPARED|COUNT) |COVERAGE FAIL|BASELINE FAIL|NO-WORSE FAIL|GUARD ERROR|REFUSED)/.test(l));
}

/**
 * The first data wake that started at or after `since` and how it ended, from the slot's wake log. A skipped wake
 * never counts. State: none | running | complete | failed.
 */
export function dataRunReading(log, since) {
  let startedAt = null;
  for (const m of log.matchAll(/(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ) scraper-wake: (wake-starting|wake-complete|wake-failed|wake-interrupted|ceiling-tripped)\b([^\n]*)/g)) {
    const [line, at, kind, rest] = m;
    if (!/\bjob=data\b/.test(rest)) continue;
    if (kind === 'wake-starting') startedAt ??= Date.parse(at) >= since ? at : null;
    else if (startedAt) return { state: kind === 'wake-complete' ? 'complete' : 'failed', startedAt, line };
  }
  return startedAt ? { state: 'running', startedAt } : { state: 'none' };
}

// The PR Gate jobs that run tests or the build. A dispatched run must finish every one; a skipped job does not count.
// The other PR Gate jobs judge a pull request's diff, which a release candidate does not have.
export const FULL_TEST_JOBS = [
  'Lint, Type-check & Unit Tests',
  'Scraper Python Extractor Tests (W-159)',
  'Scraper Document Integration (T-403)',
  'Web integration tests (Postgres + Redis)',
  'Deploy Script Tests (W-136/W-136b/W-169)',
  'Web production build (next build)',
];

export function fullTestGaps(jobs) {
  return FULL_TEST_JOBS.flatMap((name) => {
    const job = jobs.find((j) => j.name === name);
    if (!job) return [`${name}: did not run`];
    return job.conclusion === 'success' ? [] : [`${name}: ${job.conclusion ?? job.status}`];
  });
}

// D161: no approved fix waits more than 4 hours to be live. Minutes per step, from the measured split of 26 Dec;
// the data run and proof budget is not yet measured.
export const BUDGETS = { group: 60, stage: 30, proof: 75, review: 45, deploy: 15 };
export const WAIT_LIMIT = 240;

export function stepBudgets({ oldestMergedAt, candidateAt, startedAt, finishedAt }) {
  const min = (from, to) => (from && to ? Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 60_000)) : null);
  const line = (label, took, budget) => `${label}: ${took === null ? 'not measured' : `${took} min`} (budget ${budget} min)${took > budget ? ' OVER' : ''}`;
  return [
    line('Oldest fix merged to candidate merged (grouping)', min(oldestMergedAt, candidateAt), BUDGETS.group),
    line('Candidate merged to this brief (staging deploy)', min(candidateAt, startedAt), BUDGETS.stage),
    line('This brief (data run and proofs)', min(startedAt, finishedAt), BUDGETS.proof),
    line('Oldest fix waiting so far', min(oldestMergedAt, finishedAt), WAIT_LIMIT),
    `Still to come: release review and GO ${BUDGETS.review} min, production deploy and check ${BUDGETS.deploy} min`,
  ];
}

export const reviewLine = (body) => /^\s*Review:\s*(.+)$/im.exec(body ?? '')?.[1]?.trim() ?? null;

export function renderBrief({ candidate, prodSha, stagingSha, shadow, startedIst, finishedIst, checks, prLines, proofsDone, budgetLines = [] }) {
  const v = verdict(checks);
  const result = v.ready ? 'GO-READY' : `NOT-READY: ${v.failed.join('; ')}`;
  const head = shadow ? `SHADOW (deploys nothing, not the release verdict): would be ${result}` : result;
  const out = [
    `# Release brief ${candidate.slice(0, 12)}`,
    '',
    `**${head}**`,
    '',
    `Candidate ${candidate}`,
    `Production serves ${prodSha} (rollback sha). Staging serves ${stagingSha}.`,
    `Started ${startedIst}, finished ${finishedIst}.`,
    ...(proofsDone ? [`Proofs and audits finished: ${proofsDone} (give it to \`review-mechanical.mjs timing\` as --proof-done and --audit-done).`] : []),
    '',
    '| Check | Result |',
    '|---|---|',
    ...checks.map((c) => `| ${c.name} | ${c.status} |`),
  ];
  for (const c of checks) if (c.lines.length) out.push('', `## ${c.name}: ${c.status}`, ...c.lines.map((l) => `- ${l}`));
  if (budgetLines.length) out.push('', '## Step budgets (a release should reach production within 4 hours of a merge)', ...budgetLines.map((l) => `- ${l}`));
  out.push('', `## Pull requests in the release (${prLines.length})`, ...prLines.map((l) => `- ${l}`));
  return `${out.join('\n')}\n`;
}

export function capped(list, n = 25) {
  return list.length > n ? [...list.slice(0, n), `... and ${list.length - n} more (see the run log)`] : list;
}

// ---- collectors ----

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const istStamp = (d = new Date()) => `${new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 19)}+05:30`;
const ist = (d = new Date()) => `${new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 16).replace('T', ' ')} IST`;
const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();

async function api(path, { method = 'GET', body, text = false } = {}) {
  const res = await fetch(`https://api.github.com/repos/${REPO}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`GitHub ${method} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  if (res.status === 204) return null;
  return text ? res.text() : res.json();
}

const runsOf = async (workflow, query = '') => (await api(`actions/workflows/${workflow}/runs?per_page=50${query}`)).workflow_runs;

async function waitFor(runId, minutes) {
  const until = Date.now() + minutes * 60_000;
  for (;;) {
    const run = await api(`actions/runs/${runId}`);
    if (run.status === 'completed') return run;
    if (Date.now() > until) throw new Error(`run ${run.html_url} still ${run.status} after ${minutes} min`);
    await sleep(30_000);
  }
}

// Dispatches and returns the finished run. A new run is one whose id was not listed before the dispatch.
async function dispatch(workflow, ref, inputs, minutes = 40) {
  const before = new Set((await runsOf(workflow, '&event=workflow_dispatch')).map((r) => r.id));
  await api(`actions/workflows/${workflow}/dispatches`, { method: 'POST', body: { ref, inputs } });
  for (let i = 0; i < 40; i += 1) {
    await sleep(6000);
    const fresh = (await runsOf(workflow, '&event=workflow_dispatch')).filter((r) => !before.has(r.id));
    if (fresh.length) return waitFor(fresh[fresh.length - 1].id, minutes);
  }
  throw new Error(`${workflow}: the dispatched run never appeared`);
}

// Job by job, never joined: one scheduled comparison run holds a production job and a staging job, and a joined log
// would answer for both slots with the same lines. A job that never ran has no log.
async function jobLogs(runId) {
  const { jobs } = await api(`actions/runs/${runId}/jobs?per_page=50`);
  const out = [];
  for (const j of jobs.filter((x) => !['cancelled', 'skipped'].includes(x.conclusion))) {
    out.push({ conclusion: j.conclusion, log: await api(`actions/jobs/${j.id}/logs`, { text: true }) });
  }
  return out;
}

async function servedSha(base) {
  const res = await fetch(`${base}/api/version?cb=${Date.now()}`, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${base}/api/version: HTTP ${res.status}`);
  const j = await res.json();
  const sha = j?.data?.sha ?? j?.sha;
  if (!/^[0-9a-f]{7,40}$/.test(sha ?? '')) throw new Error(`${base}/api/version names no sha`);
  return sha;
}

function node(script, args = [], env = {}) {
  try {
    return { code: 0, out: execFileSync('node', [script, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024, timeout: 45 * 60_000 }) }; // install-order-ok: every script passed here imports node builtins and scripts/lib only
  } catch (err) {
    return { code: err.status ?? 2, out: `${err.stdout ?? ''}\n${err.stderr ?? ''}` };
  }
}

// One staging data run on the candidate, started here and read from the wake log until it ends. A wake that
// finds a run already going is skipped by the box and does not count, so it is asked again.
async function dataRun(ref, { shadow, since }) {
  const name = 'Staging data run on the candidate';
  const readLog = (run) => jobLogs(run.id).then((jobs) => jobs.map((j) => j.log).join('\n'));
  const readings = { slot: 'staging', topic: 'data-run', lines: '50' };
  if (shadow) {
    const done = (await runsOf('scraper-log-readings.yml')).filter((r) => r.status === 'completed' && r.created_at >= since);
    for (const run of done.slice(0, 8)) {
      const got = dataRunReading(await readLog(run), Date.parse(since));
      if (got.state === 'complete') return check(name, 'PASS', [got.line, run.html_url]);
    }
    return check(name, 'NOT RUN', [`no log reading since ${ist(new Date(since))} shows a finished data run`]);
  }
  const from = Date.now();
  let got = { state: 'none' };
  while (Date.now() < from + DATA_RUN_WAIT_MIN * 60_000) {
    if (got.state === 'none') await dispatch('scraper-run-now.yml', ref, { job: 'data' }, 10);
    await sleep(5 * 60_000);
    const run = await dispatch('scraper-log-readings.yml', ref, readings, 10);
    got = dataRunReading(await readLog(run), from);
    if (got.state === 'complete') return check(name, 'PASS', [`started ${got.startedAt}`, got.line, run.html_url]);
    if (got.state === 'failed') return check(name, 'FAIL', [got.line, run.html_url]);
  }
  return check(name, 'FAIL', [`no data run finished in ${DATA_RUN_WAIT_MIN} min (last state: ${got.state})`]);
}

async function fullTests(ref, candidate, { shadow }) {
  const name = 'Full test run on the candidate (all areas)';
  const run = shadow
    ? (await runsOf('pr-gate.yml', `&event=workflow_dispatch&head_sha=${candidate}`)).find((r) => r.status === 'completed')
    : await dispatch('pr-gate.yml', ref, {}, 60);
  if (!run) return check(name, 'NOT RUN', ['no finished dispatched PR Gate run of this sha']);
  if (run.head_sha !== candidate) return check(name, 'FAIL', [`${run.html_url} ran ${run.head_sha.slice(0, 12)}, not the candidate`]);
  const { jobs } = await api(`actions/runs/${run.id}/jobs?per_page=100`);
  const gaps = fullTestGaps(jobs);
  if (run.conclusion !== 'success') gaps.push(`the run concluded ${run.conclusion}`);
  return check(name, gaps.length ? 'FAIL' : 'PASS', [run.html_url, ...gaps]);
}

function stagingCheck(candidate, stagingSha) {
  const full = git(['rev-parse', `${stagingSha}^{commit}`]);
  if (full === candidate) return check('Candidate is on staging', 'PASS');
  const diff = git(['diff', '--name-only', candidate, full]).split('\n').filter(Boolean);
  const code = diff.filter((f) => !isDocPath(f));
  if (code.length === 0) return check('Candidate is on staging', 'PASS', [`staging serves ${full.slice(0, 12)}, which differs from the candidate in documents only`]);
  return check('Candidate is on staging', 'FAIL', [`staging serves ${full.slice(0, 12)}, which differs from the candidate in ${code.length} code file(s): ${capped(code, 5).join(', ')}`]);
}

/** Every overlapping file by name; documents and tests are marked, never only counted. */
export function overlapLines(ov) {
  const other = (f) => (isDocPath(f) ? ' (document)' : isTestPath(f) ? ' (test)' : '');
  const source = ov.filter((o) => !other(o.file));
  const rest = ov.filter((o) => other(o.file));
  return [
    `${source.length} source files changed by 2+ PRs; ${rest.length} more are documents or tests`,
    ...[...source, ...rest].map((o) => `${o.file}${other(o.file)}: ${o.prs.map((n) => `#${n}`).join(' ')}`),
  ];
}

/** none = no record proves the final head was reviewed. An exempt or script-only PR needs the gate run instead. */
export function reviewGaps(pulls, records, gatePassed, contains, all = pulls) {
  const none = [];
  for (const p of pulls) {
    if (gatePassed.get(p.number) && (isExemptBody(p.body) || /^\s*Review:\s*SCRIPT\s*@/im.test(p.body ?? ''))) continue;
    const got = reviewOf(p, records, all, contains);
    if (!got.ok) none.push(`#${p.number}: ${got.why}`);
  }
  return none;
}

async function changes(candidate, prodSha, reviewFiles) {
  const units = readCommits(prodSha, candidate);
  const page = (n) => api(`pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${n}`);
  const pulls = pullsInRelease(await closedPullsSince(page, releaseSinceIso(prodSha, candidate)), releaseShas(prodSha, candidate));
  assertUnitsListed(units, pulls);

  const parts = attributeFiles(units.filter((c) => c.pr !== null), pulls);
  // A group PR's content is its members, so it is judged through them and never called reverted itself.
  const reverted = pulls.filter((p) => !groupMembers(p.body).length && isReverted(p.number, parts.filter((e) => e.pr === p.number).flatMap((e) => e.commits), prodSha, candidate));
  const gone = new Set(reverted.map((p) => p.number));
  const live = pulls.filter((p) => !gone.has(p.number));
  const revertedCheck = check('Reverted: in the history, not in the release', reverted.length ? 'LISTED' : 'PASS', reverted.map((p) => `#${p.number} ${p.title}: a commit in the range takes it out and none of its added lines is left`));
  const overlapCheck = check('Overlapping files', 'LISTED', overlapLines(overlaps(parts.filter((e) => !gone.has(e.pr)))));

  const prLines = [];
  const gatePassed = new Map();
  for (const p of pulls) {
    const runs = await runsOf('review-gate.yml', `&head_sha=${p.head.sha}`);
    gatePassed.set(p.number, runs.some((r) => r.conclusion === 'success'));
    prLines.push(`#${p.number} ${p.head.sha.slice(0, 12)}${gone.has(p.number) ? ' REVERTED' : ''} review gate ${gatePassed.get(p.number) ? 'passed' : 'DID NOT PASS'}; review line: ${reviewLine(p.body) ?? 'none'}; ${p.title}`);
  }

  const reviewCheck = await guarded('Changes without a review record', () => {
    const records = readReviews(reviewFiles);
    const problem = exportProblem(records);
    const read = `${records.length} review records read; newest ${records.length ? ist(new Date(newestRecord(records))) : 'none'}`;
    if (problem) return check('Changes without a review record', 'FAIL', [problem, read]);
    const none = reviewGaps(live, records, gatePassed, (head, sha) => isAncestor(head, sha), pulls);
    for (const c of units.filter((u) => prOfSubject(u.subject) === null)) none.push(`commit ${c.sha.slice(0, 12)} has no PR: ${c.subject}`);
    return check('Changes without a review record', none.length ? 'FAIL' : 'PASS', [read, ...none]);
  });

  const migrations = git(['diff', '--name-only', '--diff-filter=A', prodSha, candidate, '--', 'web/drizzle']).split('\n').filter((f) => f.endsWith('.sql'));
  const migrationCheck = check('Migrations, in file order', 'LISTED', migrations.length ? migrations : ['none']);
  const oldestMergedAt = pulls.map((p) => p.merged_at).filter(Boolean).sort()[0] ?? null;
  return { checks: [reviewCheck, revertedCheck, overlapCheck, migrationCheck], prLines, oldestMergedAt };
}

async function preflight(candidate, ref, shadow) {
  const name = 'Pre-flight (production settings and migration replay)';
  const list = () => runsOf('release-preflight.yml', `&head_sha=${candidate}`);
  let found = findPassingPreflight(await list(), candidate, 24, Date.now());
  if (!found.ok && !shadow) {
    await dispatch('release-preflight.yml', ref, { slot: 'prod' });
    found = findPassingPreflight(await list(), candidate, 24, Date.now());
  }
  return found.ok ? check(name, 'PASS', [`${found.url} (${found.ageH.toFixed(1)} h old)`]) : check(name, 'FAIL', [found.reason]);
}

// The run of one slot to judge, with its log. A live brief starts it; a shadow takes the newest finished one the
// release already made. Either way the log must name the slot, so another slot's run is never read in its place.
async function slotRun(workflow, ref, slot, inputs, { shadow, since, candidate, prodSha }) {
  // The comparison guard prints its code folder, not what production serves, so only the audit run is tied to it.
  const tied = workflow === 'audit-readings.yml' ? prodSha : undefined;
  const names = (log) => runMatches(log, { slot, candidate, releaseGate: inputs.release_gate === 'true', prodSha: tied });
  const jobOf = async (run) => {
    const job = (await jobLogs(run.id)).find((j) => names(j.log));
    return job ? { run, log: job.log, conclusion: job.conclusion } : null;
  };
  if (!shadow) return jobOf(await dispatch(workflow, ref, inputs));
  const done = (await runsOf(workflow)).filter((r) => r.status === 'completed' && !['cancelled', 'skipped'].includes(r.conclusion) && r.created_at >= since);
  for (const run of done.slice(0, 8)) {
    const got = await jobOf(run);
    if (got) return got;
  }
  return null;
}

const noRun = (slot, since) => `no finished ${slot} run of this candidate since ${ist(new Date(since))}`;

async function comparison(ref, mode) {
  const name = '400-day comparison (staging against production)';
  const lines = [];
  let status = 'PASS';
  // Production first: the staging run is judged against the stored production run.
  for (const inputs of [{ slot: 'prod' }, { slot: 'staging', release_gate: 'true' }]) {
    if (inputs.slot === 'prod' && mode.prodIsCandidate) {
      status = 'NOT RUN';
      lines.push('production already serves the candidate: a production run now would compare the candidate with itself');
      continue;
    }
    const got = await slotRun('reference-diff-guard.yml', ref, inputs.slot, inputs, mode);
    if (!got) {
      if (!mode.shadow) return check(name, 'FAIL', [...lines, `the ${inputs.slot} run is not of this slot and candidate`]);
      status = status === 'FAIL' ? status : 'NOT RUN';
      lines.push(noRun(inputs.slot, mode.since));
      continue;
    }
    const log = guardLines(got.log);
    lines.push(`${inputs.slot}: ${got.conclusion} ${got.run.html_url}`, ...capped(log.map((l) => `${inputs.slot} ${l.trim()}`), 30));
    if (inputs.slot === 'staging' && got.conclusion !== 'success') status = 'FAIL';
    if (inputs.slot === 'prod' && !log.some((l) => l.startsWith('Against '))) status = 'FAIL';
  }
  return check(name, status, lines);
}

async function auditRuns(ref, mode) {
  const name = 'Coverage and substance audits';
  const read = {};
  const links = [];
  for (const slot of ['prod', 'staging']) {
    const got = await slotRun('audit-readings.yml', ref, slot, { slot }, mode);
    if (!got) return check(name, mode.shadow ? 'NOT RUN' : 'FAIL', [mode.shadow ? noRun(slot, mode.since) : `the ${slot} run is not of this slot and candidate`]);
    read[slot] = auditReadings(got.log);
    links.push(`${slot}: ${got.run.html_url}`);
    for (const audit of ['coverage', 'substance']) {
      const one = read[slot][audit];
      const broken = one ? auditBroken(one.code, one.failures) : 'did not finish';
      if (broken) return check(name, 'FAIL', [...links, `${slot} ${audit} audit: ${broken}`]);
    }
  }
  const merged = (r) => new Map(['coverage', 'substance'].flatMap((a) => [...r[a].failures].map(([n, v]) => [`${a}: ${n}`, v])));
  const staging = merged(read.staging);
  const prod = merged(read.prod);
  const { worse, shared } = compareFailures(staging, prod, failureSize);
  return check(name, worse.length ? 'FAIL' : 'PASS', [
    ...links,
    ...worse.map((n) => `new or larger on staging: ${n} (staging ${staging.get(n)}, production ${prod.get(n) ?? 0})`),
    ...shared.map((n) => `failing on production too, not from this release: ${n} (staging ${staging.get(n)}, production ${prod.get(n)})`),
  ]);
}

function auditProd() {
  const name = 'Public-site audit (audit:prod)';
  const failures = {};
  for (const [slot, base] of [['prod', PROD], ['staging', STAGING]]) {
    const { code, out } = node('scripts/audit-prod.mjs', [], { BASE_URL: base });
    failures[slot] = auditProdFailures(out);
    const finished = /^=== \d+\/\d+ passed, \d+ failed ===$/m.test(out);
    const broken = finished ? auditBroken(code, failures[slot]) : `did not finish (exit ${code})`;
    if (broken) return check(name, 'FAIL', [`${slot}: ${broken}: ${out.trim().slice(-200)}`]);
  }
  const { worse, shared } = compareFailures(failures.staging, failures.prod, failureSize);
  return check(name, worse.length ? 'FAIL' : 'PASS', [
    ...worse.map((n) => `new or larger on staging: ${n}: ${failures.staging.get(n)}`),
    ...shared.map((n) => `fails on production too, not from this release: ${n}`),
  ]);
}

function values(outDir) {
  const name = 'Value check of every value the release changes (D143)';
  const dir = `${outDir}/values`;
  const { code, out } = node('scripts/audit-release-values.mjs', ['--prod', PROD, '--staging', STAGING, '--out', dir, '--gate']);
  const tail = out.trim().split('\n').slice(-25);
  const report = existsSync(`${dir}/release-values.md`) ? ['full list: release-values.md in the run artifact'] : [];
  if (code === 0) return check(name, 'PASS', [...tail.slice(-8), ...report]);
  return check(name, 'FAIL', [code === 1 ? 'a changed value is wrong or a proven value goes blank' : `the run is not trusted (exit ${code})`, ...tail, ...report]);
}

function noGmp() {
  const { code, out } = node('scripts/ci/check-no-public-gmp.mjs');
  return check('No GMP on public surfaces', code === 0 ? 'PASS' : 'FAIL', code === 0 ? [] : out.trim().split('\n').slice(-10));
}

// One collector that throws is a failed check with its cause, never a missing line.
async function guarded(name, fn) {
  try {
    return await fn();
  } catch (err) {
    return check(name, 'FAIL', [`could not run: ${err.message}${err.cause ? ` (${err.cause.code ?? err.cause.message})` : ''}`]);
  }
}

async function main() {
  const { values: args } = parseArgs({
    options: {
      candidate: { type: 'string' }, ref: { type: 'string', default: 'main' }, 'prod-sha': { type: 'string' },
      shadow: { type: 'boolean', default: false }, since: { type: 'string' }, out: { type: 'string', default: 'release-brief' },
      reviews: { type: 'string', multiple: true, default: [] },
    },
  });
  if (!args.candidate || !process.env.GH_TOKEN) {
    console.error('usage: GH_TOKEN=... node scripts/ci/release-brief.mjs --candidate <sha> [--ref branch] [--prod-sha sha] [--shadow] [--since iso] --reviews file...');
    process.exit(2);
  }
  const { shadow } = args;
  const started = new Date();
  mkdirSync(args.out, { recursive: true });
  const candidate = git(['rev-parse', `${args.candidate}^{commit}`]);
  const prodSha = git(['rev-parse', `${args['prod-sha'] ?? (await servedSha(PROD))}^{commit}`]);
  const stagingSha = await servedSha(STAGING);
  const mode = { shadow, candidate, prodSha, prodIsCandidate: candidate.startsWith(await servedSha(PROD)), since: new Date(args.since ?? git(['show', '-s', '--format=%cI', candidate])).toISOString().slice(0, 19) + 'Z' };
  if (!shadow) {
    const head = (await api(`commits/${encodeURIComponent(args.ref)}`)).sha;
    if (head !== candidate) throw new Error(`--ref ${args.ref} is at ${head.slice(0, 12)}, not at the candidate: the runs it starts would check other code`);
  }

  const change = await changes(candidate, prodSha, args.reviews);
  const checks = [];
  checks.push(await guarded('Candidate is on staging', () => stagingCheck(candidate, stagingSha)));
  // Both start now, beside the staging proof. The comparison and audits wait for the data run: they read what it wrote.
  const tests = guarded('Full test run on the candidate (all areas)', () => fullTests(args.ref, candidate, mode));
  checks.push(await guarded('Staging data run on the candidate', () => dataRun(args.ref, mode)));
  checks.push(await guarded('Pre-flight (production settings and migration replay)', () => preflight(candidate, args.ref, shadow)));
  checks.push(await guarded('400-day comparison (staging against production)', () => comparison(args.ref, mode)));
  checks.push(await guarded('Coverage and substance audits', () => auditRuns(args.ref, mode)));
  checks.push(await guarded('Public-site audit (audit:prod)', auditProd));
  checks.push(await guarded('Value check of every value the release changes (D143)', () => values(args.out)));
  checks.push(noGmp());
  checks.push(await tests);
  checks.push(...change.checks);
  // Staging may move while the checks run: what they read must still be what they were asked about.
  {
    const after = await guarded('Staging did not change during the checks', async () => {
      const now = await servedSha(STAGING);
      return check('Staging did not change during the checks', now === stagingSha ? 'PASS' : 'FAIL', now === stagingSha ? [] : [`was ${stagingSha}, now ${now}`]);
    });
    checks.push(after);
  }

  const finished = new Date();
  const budgetLines = stepBudgets({
    oldestMergedAt: change.oldestMergedAt,
    candidateAt: git(['show', '-s', '--format=%cI', candidate]),
    startedAt: started.toISOString(),
    finishedAt: finished.toISOString(),
  });
  const brief = renderBrief({ candidate, prodSha, stagingSha, shadow, startedIst: ist(started), finishedIst: ist(finished), proofsDone: istStamp(finished), budgetLines, checks, prLines: change.prLines });
  writeFileSync(`${args.out}/brief.md`, brief);
  console.log('-----BEGIN RELEASE BRIEF-----');
  console.log(brief);
  console.log('-----END RELEASE BRIEF-----');
  process.exit(verdict(checks).ready ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(`release brief not built: ${err.message}`);
    process.exit(2);
  });
}
