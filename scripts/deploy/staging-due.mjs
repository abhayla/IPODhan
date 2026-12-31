#!/usr/bin/env node
// Should staging take main now? (row E-test-site-self-update, rule .claude/rules/staging-deploy-cadence.md)
// GitHub Actions asks (staging-auto.mjs); a deploy is dispatched only when main has been quiet for 10 minutes and nothing is in the way.
// The test site often serves a release candidate built beside main, so three things protect it: a hold a release
// thread sets (it always ends by a time limit), the candidate check below, and the same two checks run again by
// deploy-linux.yml itself (`--guard-only`), so a release branch's copy of the start script cannot bypass them.
// Exit 0 = due (or clear), 1 = not due (or held), 2 = could not decide (nothing is deployed). The reason is printed.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const QUIET_MS = 10 * 60 * 1000;
export const MAX_HOLD_MS = 24 * 60 * 60 * 1000;
export const CANDIDATE_MS = 24 * 60 * 60 * 1000;
export const RETRY_AFTER_MS = 10 * 60 * 1000;
export const MAX_DEPLOYS_PER_HEAD = 2;
export const HOLD_LABEL = 'staging-hold';
// Workflows that read staging for a release: while one is queued or running, the sha it reads must not move.
export const PROOF_WORKFLOWS = ['release-brief.yml', 'release-preflight.yml', 'reference-diff-guard.yml', 'audit-readings.yml', 'scraper-run-now.yml'];
// Row E-testsite-hold-enforced (requirement 14.3). GitHub cannot read the tracker, so a stage 1 pass is one closed
// issue with this label. The repository is public, so it counts only when its author also has write access: an outsider's
// issue is refused even if it somehow carries the label.
const WRITERS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
export const STAGE1_LABEL = 'release-stage1';
const BUSY = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);

const ist = (ms) => `${new Date(ms + 330 * 60_000).toISOString().slice(0, 16).replace('T', ' ')} IST`;

/**
 * A hold is an open issue labelled staging-hold with a line `until: <ISO time with Z or an offset>`. It never lasts
 * more than 24 h from when the issue was opened, so a forgotten or mistyped hold cannot freeze the test site.
 */
export function activeHold(issues, now) {
  for (const i of issues) {
    const until = /^\s*until:\s*(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))\s*$/im.exec(i.body ?? '')?.[1];
    const cap = Date.parse(i.created_at) + MAX_HOLD_MS;
    if (!Number.isFinite(cap)) return `issue #${i.number} is labelled ${HOLD_LABEL} and its opening time cannot be read: held`;
    const asked = until ? Date.parse(until.replace(' ', 'T')) : NaN; // an impossible time such as 24:30 is NaN
    const end = Number.isFinite(asked) ? Math.min(asked, cap) : cap;
    if (end > now) return `issue #${i.number} holds staging until ${ist(end)}${Number.isFinite(asked) ? '' : " (no readable 'until:' line, so the 24 h limit applies)"}`;
  }
  return null;
}

export const autoSha = (issue) => /^auto-sha:\s*([0-9a-f]{40})\s*$/m.exec(issue.body ?? '')?.[1] ?? null;

const stage1Line = (sha) => `sha: ${sha}`;
const passedFor = (issues, sha) => issues.some((i) => WRITERS.has(i.author_association) && new RegExp(`^${stage1Line(sha)}\\s*$`, 'm').test(i.body ?? ''));
const readStage1 = (call) => call(`issues?state=all&labels=${STAGE1_LABEL}&per_page=100`);

/** Why this version may not take the test site, or null. A record that cannot be read refuses. */
export async function stage1Refusal(call, sha) {
  let issues;
  try {
    issues = await readStage1(call);
  } catch (err) {
    return `the stage 1 records cannot be read (${err.message.split('\n')[0]})`;
  }
  if (!Array.isArray(issues)) return 'the stage 1 records cannot be read';
  if (passedFor(issues, sha)) return null;
  return `no finished stage 1 pass for ${sha.slice(0, 12)}: run release-brief.mjs --stage 1 on this exact version first`;
}

/** Written by release-brief.mjs when stage 1 passes. No tracker text: the repository is public. */
export async function recordStage1(call, sha) {
  if (passedFor(await readStage1(call), sha)) return `stage 1 pass of ${sha.slice(0, 12)} is already recorded`;
  const made = await call('issues', { method: 'POST', body: { title: `stage 1 passed: ${sha.slice(0, 12)}`, body: stage1Line(sha), labels: [STAGE1_LABEL] } });
  await call(`issues/${made.number}`, { method: 'PATCH', body: { state: 'closed' } });
  return `stage 1 pass of ${sha.slice(0, 12)} recorded: issue #${made.number}`;
}

/** The release review said go and every check passed: the test site is no longer needed. */
export async function freeHold(call, sha) {
  const open = (await call(`issues?state=open&labels=${HOLD_LABEL}&per_page=30`)).filter((i) => autoSha(i) === sha);
  for (const i of open) {
    await call(`issues/${i.number}/comments`, { method: 'POST', body: { body: `release review GO and every check passed for ${sha.slice(0, 12)}` } });
    await call(`issues/${i.number}`, { method: 'PATCH', body: { state: 'closed' } });
  }
  return open.length ? `test site freed: closed hold ${open.map((i) => `#${i.number}`).join(', ')}` : 'no automatic hold was open for this version (close a hand hold yourself)';
}

/**
 * Why the test site must not be replaced now, or null. `offMain`: the served sha is not in main. `onProd`:
 * production already serves it (or a later commit that contains it). null = could not be read. `released`: its hold
 * was closed (review GO, or given up by hand).
 */
export function guard({ served, builtAt, offMain, onProd, released, holds, proofRuns, now }) {
  const held = activeHold(holds, now);
  if (held) return { why: held };
  const proof = proofRuns.find((r) => BUSY.has(r.status));
  if (proof) return { why: `release check running: ${proof.name} ${proof.html_url ?? ''}`.trim() };
  if (!served) return { why: 'cannot read what staging serves, so it may be a release candidate', undecided: true };
  if (offMain === false) return null;
  if (offMain !== true) return { why: `cannot tell whether ${served.slice(0, 12)} is in main`, undecided: true };
  if (onProd === true || released === true) return null;
  const until = Date.parse(builtAt) + CANDIDATE_MS;
  if (!Number.isFinite(until)) return { why: `${served.slice(0, 12)} is not in main and its build time cannot be read`, undecided: true };
  if (until > now) return { why: `staging serves ${served.slice(0, 12)}, a release candidate that is not live yet; kept until ${ist(until)}` };
  return null;
}

const deployable = (files) => files.some((f) => !f.endsWith('.md') && !f.startsWith('docs/'));

/** Pure decision. `served` null = staging did not say; `changed` null = the change list could not be made. */
export function stagingDue({ head, headAt, served, builtAt, offMain, onProd, released, changed, deployRuns, proofRuns, holds, liveRun, load, cpuCount, now }) {
  const no = (why, undecided = false) => ({ due: false, why, undecided });
  if (served && head.startsWith(served)) return no(`staging already serves the head of main (${head.slice(0, 12)})`);
  if (served && changed && !deployable(changed)) return no('only documents changed since the served sha');
  const quiet = now - Date.parse(headAt);
  if (!(quiet >= QUIET_MS)) return no(`main moved ${Math.floor(quiet / 60_000)} min ago; needs ${QUIET_MS / 60_000} quiet minutes`);
  const block = guard({ served, builtAt, offMain, onProd, released, holds, proofRuns, now });
  if (block) return no(block.why, block.undecided);
  if (liveRun !== false) return no(liveRun === true ? 'a staging data run is live' : 'cannot tell whether a data run is live');
  if (deployRuns.some((r) => BUSY.has(r.status))) return no('a deploy is already queued or running');
  if (load >= cpuCount) return no(`box load ${load.toFixed(2)} is at or above its ${cpuCount} CPUs`);
  // Any conclusion counts: a success that leaves the served sha unreadable must not redeploy again and again.
  const tries = deployRuns.filter((r) => r.head_sha === head && r.status === 'completed' && !r.head_branch?.startsWith('release/'));
  if (tries.length >= MAX_DEPLOYS_PER_HEAD) return no(`${tries.length} deploys of ${head.slice(0, 12)} already ran and staging does not serve it now (failed, or replaced since): deploy by hand or wait for main to move`);
  if (tries.some((r) => now - Date.parse(r.updated_at) < RETRY_AFTER_MS)) return no(`a deploy of ${head.slice(0, 12)} ran under 10 minutes ago`);
  return { due: true, why: `main ${head.slice(0, 12)} quiet for ${Math.floor(quiet / 60_000)} min; staging serves ${served.slice(0, 12)}` };
}

// ---- collectors ----

const REPO = process.env.STAGING_WINDOW_REPO || 'abhayla/IPODhan';
// The Actions runner has no gh CLI, so workflows pass their token in STAGING_GUARD_TOKEN; a person can run this with gh.
export async function api(path, { method = 'GET', body } = {}) {
  const token = process.env.STAGING_GUARD_TOKEN;
  if (!token) {
    if (method !== 'GET') throw new Error(`STAGING_GUARD_TOKEN is needed to ${method} ${path}`);
    // install-order-ok: runs the gh binary of whoever checks by hand; no test reaches it
    return JSON.parse(execFileSync(process.env.GH_BIN || 'gh', ['api', `repos/${REPO}/${path}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 }));
  }
  const res = await fetch(`https://api.github.com/repos/${REPO}/${path}`, { method, body: body && JSON.stringify(body), headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`GitHub ${res.status} for ${method} ${path}`);
  return res.status === 204 ? null : res.json();
}

/** The sha and build time a site reports on /api/version, or null. */
export async function version(urls) {
  for (const url of urls) {
    try {
      const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(10_000) });
      const j = await res.json();
      const sha = j?.data?.sha ?? j?.sha;
      if (res.ok && /^[0-9a-f]{7,40}$/.test(sha ?? '')) return { sha, builtAt: j?.data?.builtAt ?? j?.builtAt };
    } catch (err) {
      console.error(`served sha not read from ${url}: ${err.cause?.code ?? err.message}`);
    }
  }
  return null;
}

function stagingUrls() {
  // Never guess a port: another slot (production) may answer on it and make staging look clear.
  let port;
  try {
    port = /^PORT=(\d+)/m.exec(readFileSync('/var/www/ipodhan/shared/env/staging/web.env.local', 'utf8'))?.[1];
  } catch { /* only the public address then */ }
  return [...(port ? [`http://127.0.0.1:${port}/api/version`] : []), `https://staging.ipodhan.com/api/version?cb=${Date.now()}`];
}

// compare/base...head: 'ahead' or 'diverged' means head has commits base lacks.
export async function contains(base, head) {
  try {
    const { status } = await api(`compare/${base}...${head}`);
    return status === 'behind' || status === 'identical';
  } catch (err) {
    console.error(`compare ${base.slice(0, 12)}...${head.slice(0, 12)} not read: ${err.message.split('\n')[0]}`);
    return null;
  }
}

export const runs = async (workflow) => (await api(`actions/workflows/${workflow}/runs?per_page=30`)).workflow_runs;

/** Everything `guard` needs. */
export async function guardFacts() {
  const staging = await version(stagingUrls());
  const served = staging?.sha ?? null;
  let offMain = null;
  let onProd = null;
  if (served) {
    const inMain = await contains('main', served);
    offMain = inMain === null ? null : !inMain;
    if (offMain) {
      const prod = await version([`https://ipodhan.com/api/version?cb=${Date.now()}`]);
      if (prod) onProd = await contains(prod.sha, served);
    }
  }
  const proofRuns = (await Promise.all(PROOF_WORKFLOWS.map(runs))).flat();
  const holds = await api(`issues?state=open&labels=${HOLD_LABEL}&per_page=30`);
  let released = false;
  if (offMain && onProd !== true) {
    const closed = await api(`issues?state=closed&labels=${HOLD_LABEL}&sort=updated&per_page=30`);
    released = closed.some((i) => autoSha(i)?.startsWith(served));
  }
  return { served, builtAt: staging?.builtAt, offMain, onProd, released, holds, proofRuns, now: Date.now() };
}

// The same pattern the deploy refuses on (live_cron_wake_pids in deploy-linux.sh), for the staging slot.
export function liveDataRun() {
  const link = process.env.STAGING_CURRENT_LINK || '/var/www/ipodhan/current-staging';
  try {
    // install-order-ok: pgrep, a system binary
    execFileSync('pgrep', ['-f', `${link}/(scripts/[s]craper-wake[.]sh|[^ ]*node_modules/[t]sx/dist/)`], { stdio: 'ignore' });
    return true;
  } catch (err) {
    return err.status === 1 ? false : null;
  }
}

async function main(argv) {
  if (!argv.includes('--guard-only')) throw new Error('usage: staging-due.mjs --guard-only');
  const block = guard(await guardFacts());
  console.log(block ? `HELD: ${block.why}` : 'CLEAR: no hold and no release candidate on staging');
  process.exit(!block ? 0 : block.undecided ? 2 : 1);
}

// Real paths on both sides: the file can be reached through a symlink.
function runDirectly() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (runDirectly()) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`cannot decide: ${err.message.split('\n')[0]}`);
    process.exit(2);
  });
}
