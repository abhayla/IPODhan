#!/usr/bin/env node
// The release brief: every check a release needs, run for one candidate sha, written as one short page that ends
// in GO-READY or names the exact failing check. The release review (REL) reads this and nothing else.
// It runs the existing gates and audits; it judges nothing they do not, and it never deploys.
//
//   GH_TOKEN=... node scripts/ci/release-brief.mjs --candidate <sha> [--ref <branch at that sha>] [--prod-sha <sha>]
//       [--read-only] [--out dir]
// --read-only  dispatches nothing and touches no runner: run-based checks read the runs that already exist for the
//              candidate (a dry run against an old release, or a look while staging is in use). Never GO-READY.
// Exit 0 = GO-READY, 1 = NOT-READY, 2 = the brief could not be built.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { findPassingPreflight } from '../deploy/preflight-gate.mjs';
import { closedPullsSince, commitTimeIso, overlaps, prOfSubject, pullsInRelease, readCommits, releaseShas, unreviewed } from './release-overlap.mjs';

const REPO = process.env.GITHUB_REPOSITORY || 'abhayla/IPODhan';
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

/** Failed check name -> violation count, from the audit-readings job log (coverage and substance). */
export function auditReadingFailures(log) {
  const out = new Map();
  for (const line of log.split('\n')) {
    const m = /\[FAIL\] (.+?)(?:\s+violations: (\d+)|\s+\((.*)\))?\s*$/.exec(line.replace(/\u001b\[[0-9;]*m/g, ''));
    if (m) out.set(m[1].trim(), Math.max(out.get(m[1].trim()) ?? 0, Number(m[2] ?? 1)));
  }
  return out;
}

export const auditFinished = (log) => /AUDIT_COVERAGE_EXIT=\d/.test(log) && /AUDIT_SUBSTANCE_EXIT=\d/.test(log);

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

export function guardLines(log) {
  return log
    .split('\n')
    .map((l) => l.replace(/^\S+Z /, ''))
    .filter((l) => /^(Against |  (NEW|NEW-IPO|CHANGED|WORSE|NOT-COMPARED|COUNT) |COVERAGE FAIL|BASELINE FAIL|NO-WORSE FAIL|GUARD ERROR|REFUSED)/.test(l));
}

/** none = no review claim anywhere; lineOnly = a claim the Review gate never confirmed on that head. */
export function reviewGaps(pulls, noLine, gatePassed) {
  const none = [];
  const lineOnly = [];
  for (const p of pulls) {
    if (gatePassed.get(p.number)) continue;
    if (noLine.has(p.number)) none.push(`#${p.number}: no review line and no passing review gate run`);
    else lineOnly.push(`#${p.number} at ${p.head.sha.slice(0, 12)}`);
  }
  return { none, lineOnly };
}

export const reviewLine = (body) => /^\s*Review:\s*(.+)$/im.exec(body ?? '')?.[1]?.trim() ?? null;

export function renderBrief({ candidate, prodSha, stagingSha, readOnly, startedIst, finishedIst, checks, prLines }) {
  const v = verdict(checks);
  const head = readOnly ? 'READ-ONLY (dry run, not a release verdict)' : v.ready ? 'GO-READY' : `NOT-READY: ${v.failed.join('; ')}`;
  const out = [
    `# Release brief ${candidate.slice(0, 12)}`,
    '',
    `**${head}**`,
    '',
    `Candidate ${candidate}`,
    `Production serves ${prodSha} (rollback sha). Staging serves ${stagingSha}.`,
    `Started ${startedIst}, finished ${finishedIst}.`,
    '',
    '| Check | Result |',
    '|---|---|',
    ...checks.map((c) => `| ${c.name} | ${c.status} |`),
  ];
  for (const c of checks) if (c.lines.length) out.push('', `## ${c.name}: ${c.status}`, ...c.lines.map((l) => `- ${l}`));
  out.push('', `## Pull requests in the release (${prLines.length})`, ...prLines.map((l) => `- ${l}`));
  return `${out.join('\n')}\n`;
}

export function capped(list, n = 25) {
  return list.length > n ? [...list.slice(0, n), `... and ${list.length - n} more (see the run log)`] : list;
}

// ---- collectors ----

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

async function jobLogs(runId) {
  const { jobs } = await api(`actions/runs/${runId}/jobs?per_page=50`);
  const logs = [];
  for (const j of jobs) logs.push(await api(`actions/jobs/${j.id}/logs`, { text: true }));
  return logs.join('\n');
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

function stagingCheck(candidate, stagingSha) {
  const full = git(['rev-parse', `${stagingSha}^{commit}`]);
  if (full === candidate) return check('Candidate is on staging', 'PASS');
  const diff = git(['diff', '--name-only', candidate, full]).split('\n').filter(Boolean);
  const code = diff.filter((f) => !isDocPath(f));
  if (code.length === 0) return check('Candidate is on staging', 'PASS', [`staging serves ${full.slice(0, 12)}, which differs from the candidate in documents only`]);
  return check('Candidate is on staging', 'FAIL', [`staging serves ${full.slice(0, 12)}, which differs from the candidate in ${code.length} code file(s): ${capped(code, 5).join(', ')}`]);
}

async function changes(candidate, prodSha) {
  const units = readCommits(prodSha, candidate);
  const page = (n) => api(`pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${n}`);
  const pulls = pullsInRelease(await closedPullsSince(page, commitTimeIso(prodSha)), releaseShas(prodSha, candidate));

  const ov = overlaps(units.filter((c) => c.pr !== null));
  const source = ov.filter((o) => !isDocPath(o.file) && !isTestPath(o.file));
  const overlapCheck = check('Overlapping files', 'LISTED', [
    `${source.length} source files changed by 2+ merged units; ${ov.length - source.length} more are documents or tests`,
    ...capped(source.map((o) => `${o.file}: ${o.prs.map((n) => `#${n}`).join(' ')}`), 40),
  ]);

  const noLine = new Set(unreviewed(pulls.map((p) => p.number), Object.fromEntries(pulls.map((p) => [p.number, p.body ?? '']))));
  const prLines = [];
  const gatePassed = new Map();
  for (const p of pulls) {
    const runs = await runsOf('review-gate.yml', `&head_sha=${p.head.sha}`);
    gatePassed.set(p.number, runs.some((r) => r.conclusion === 'success'));
    prLines.push(`#${p.number} ${p.head.sha.slice(0, 12)} review gate ${gatePassed.get(p.number) ? 'passed' : 'DID NOT PASS'}; review line: ${reviewLine(p.body) ?? 'none'}; ${p.title}`);
  }
  const noPr = units.filter((c) => prOfSubject(c.subject) === null);
  const { none, lineOnly } = reviewGaps(pulls, noLine, gatePassed);
  for (const c of noPr) none.push(`commit ${c.sha.slice(0, 12)} has no PR: ${c.subject}`);
  const reviewCheck = check('Changes without a review record', none.length ? 'FAIL' : 'PASS', none);
  // A runner cannot read the tracker, so a PASS line proves a claim, not a record: the release reviewer (rule R11)
  // applies UNREVIEWED to each of these.
  const gateCheck = check('Review line but no passing review gate run (reviewer checks the record)', lineOnly.length ? 'LISTED' : 'PASS', lineOnly);

  const migrations = git(['diff', '--name-only', '--diff-filter=A', prodSha, candidate, '--', 'web/drizzle']).split('\n').filter((f) => f.endsWith('.sql'));
  const migrationCheck = check('Migrations, in file order', 'LISTED', migrations.length ? migrations : ['none']);
  return { checks: [reviewCheck, gateCheck, overlapCheck, migrationCheck], prLines };
}

async function preflight(candidate, ref, readOnly) {
  const name = 'Pre-flight (production settings and migration replay)';
  const list = () => runsOf('release-preflight.yml', `&head_sha=${candidate}`);
  let found = findPassingPreflight(await list(), candidate, 24, Date.now());
  if (!found.ok && !readOnly) {
    await dispatch('release-preflight.yml', ref, { slot: 'prod' });
    found = findPassingPreflight(await list(), candidate, 24, Date.now());
  }
  return found.ok ? check(name, 'PASS', [`${found.url} (${found.ageH.toFixed(1)} h old)`]) : check(name, 'FAIL', [found.reason]);
}

async function comparison(candidate, ref, readOnly) {
  const name = '400-day comparison (staging against production)';
  if (readOnly) return check(name, 'NOT RUN', ['read-only: the comparison writes its baseline on the runner']);
  const lines = [];
  let ok = true;
  // Production first: the staging run is judged against the stored production run.
  for (const inputs of [{ slot: 'prod' }, { slot: 'staging', release_gate: 'true' }]) {
    const run = await dispatch('reference-diff-guard.yml', ref, inputs);
    const raw = await jobLogs(run.id);
    // A run another person started in the same minute could be picked up: the log must name the slot asked for.
    if (!raw.includes(`slot=${inputs.slot} `)) return check(name, 'FAIL', [`run ${run.html_url} does not name slot ${inputs.slot} (${run.conclusion})`]);
    const log = guardLines(raw);
    lines.push(`${inputs.slot}: ${run.conclusion} ${run.html_url}`, ...capped(log.map((l) => `${inputs.slot} ${l.trim()}`), 30));
    if (inputs.slot === 'staging' && run.conclusion !== 'success') ok = false;
    if (inputs.slot === 'prod' && !log.some((l) => l.startsWith('Against '))) ok = false;
  }
  return check(name, ok ? 'PASS' : 'FAIL', lines);
}

async function auditReadings(ref, readOnly) {
  const name = 'Coverage and substance audits';
  if (readOnly) return check(name, 'NOT RUN', ['read-only: no runner job started']);
  const failures = {};
  const links = [];
  for (const slot of ['prod', 'staging']) {
    const run = await dispatch('audit-readings.yml', ref, { slot });
    const log = await jobLogs(run.id);
    if (!auditFinished(log) || !log.includes(`slot=${slot} `)) return check(name, 'FAIL', [`the ${slot} audit run did not finish both audits: ${run.html_url}`]);
    failures[slot] = auditReadingFailures(log);
    links.push(`${slot}: ${run.html_url}`);
  }
  const { worse, shared } = compareFailures(failures.staging, failures.prod, (n) => n);
  return check(name, worse.length ? 'FAIL' : 'PASS', [
    ...links,
    ...worse.map((n) => `new or larger on staging: ${n} (staging ${failures.staging.get(n)}, production ${failures.prod.get(n) ?? 0})`),
    ...shared.map((n) => `failing on production too, not from this release: ${n} (staging ${failures.staging.get(n)}, production ${failures.prod.get(n)})`),
  ]);
}

function auditProd() {
  const name = 'Public-site audit (audit:prod)';
  const failures = {};
  for (const [slot, base] of [['prod', PROD], ['staging', STAGING]]) {
    const { out } = node('scripts/audit-prod.mjs', [], { BASE_URL: base });
    if (!/^=== \d+\/\d+ passed, \d+ failed ===$/m.test(out)) return check(name, 'FAIL', [`the audit did not finish on ${slot}: ${out.trim().slice(-200)}`]);
    failures[slot] = auditProdFailures(out);
  }
  const { worse, shared } = compareFailures(failures.staging, failures.prod);
  return check(name, worse.length ? 'FAIL' : 'PASS', [
    ...worse.map((n) => `fails on staging only: ${n}: ${failures.staging.get(n)}`),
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
      'read-only': { type: 'boolean', default: false }, out: { type: 'string', default: 'release-brief' },
    },
  });
  if (!args.candidate || !process.env.GH_TOKEN) {
    console.error('usage: GH_TOKEN=... node scripts/ci/release-brief.mjs --candidate <sha> [--ref branch] [--prod-sha sha] [--read-only]');
    process.exit(2);
  }
  const readOnly = args['read-only'];
  const started = new Date();
  mkdirSync(args.out, { recursive: true });
  const candidate = git(['rev-parse', `${args.candidate}^{commit}`]);
  const prodSha = git(['rev-parse', `${args['prod-sha'] ?? (await servedSha(PROD))}^{commit}`]);
  const stagingSha = await servedSha(STAGING);
  if (!readOnly) {
    const head = (await api(`commits/${encodeURIComponent(args.ref)}`)).sha;
    if (head !== candidate) throw new Error(`--ref ${args.ref} is at ${head.slice(0, 12)}, not at the candidate: the runs it starts would check other code`);
  }

  const change = await changes(candidate, prodSha);
  const checks = [];
  if (!readOnly) checks.push(await guarded('Candidate is on staging', () => stagingCheck(candidate, stagingSha)));
  checks.push(await guarded('Pre-flight (production settings and migration replay)', () => preflight(candidate, args.ref, readOnly)));
  checks.push(await guarded('400-day comparison (staging against production)', () => comparison(candidate, args.ref, readOnly)));
  checks.push(await guarded('Coverage and substance audits', () => auditReadings(args.ref, readOnly)));
  if (!readOnly) {
    checks.push(await guarded('Public-site audit (audit:prod)', auditProd));
    checks.push(await guarded('Value check of every value the release changes (D143)', () => values(args.out)));
  }
  checks.push(noGmp());
  checks.push(...change.checks);
  // Staging may move while the checks run: what they read must still be what they were asked about.
  if (!readOnly) {
    const after = await guarded('Staging did not change during the checks', async () => {
      const now = await servedSha(STAGING);
      return check('Staging did not change during the checks', now === stagingSha ? 'PASS' : 'FAIL', now === stagingSha ? [] : [`was ${stagingSha}, now ${now}`]);
    });
    checks.push(after);
  }

  const brief = renderBrief({ candidate, prodSha, stagingSha, readOnly, startedIst: ist(started), finishedIst: ist(), checks, prLines: change.prLines });
  writeFileSync(`${args.out}/brief.md`, brief);
  console.log('-----BEGIN RELEASE BRIEF-----');
  console.log(brief);
  console.log('-----END RELEASE BRIEF-----');
  process.exit(!readOnly && verdict(checks).ready ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(`release brief not built: ${err.message}`);
    process.exit(2);
  });
}
