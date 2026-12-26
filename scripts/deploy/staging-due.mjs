#!/usr/bin/env node
// Should staging deploy main now? (D163, rule .claude/rules/staging-deploy-cadence.md)
// The VPS cron asks every 10 minutes; a deploy is dispatched only when main has been quiet for 20 minutes and
// nothing is in the way: no release proof, no live data run, no deploy queued or running, a box that is not loaded.
// Anything that cannot be read holds the deploy, except the served sha (a staging that cannot answer may need the code).
// Exit 0 = due, 1 = not due (the reason is printed), 2 = could not decide.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { fileURLToPath } from 'node:url';

export const QUIET_MS = 20 * 60 * 1000;
export const RETRY_AFTER_MS = 60 * 60 * 1000;
export const MAX_DEPLOYS_PER_HEAD = 2;
export const HOLD_LABEL = 'staging-hold';
// Workflows that read staging for a release: while one is queued or running, the sha it reads must not move.
export const PROOF_WORKFLOWS = ['release-brief.yml', 'release-preflight.yml', 'reference-diff-guard.yml', 'audit-readings.yml', 'scraper-run-now.yml'];
const BUSY = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);

/** A hold is an open issue labelled staging-hold carrying `until: <ISO time with Z or an offset>`. */
export function activeHold(issues, now) {
  for (const i of issues) {
    const until = /^\s*until:\s*(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))\s*$/im.exec(i.body ?? '')?.[1];
    if (!until) return `issue #${i.number} is labelled ${HOLD_LABEL} with no readable 'until: <time with zone>' line: held until it is fixed or closed`;
    if (Date.parse(until.replace(' ', 'T')) > now) return `issue #${i.number} holds staging until ${until}`;
  }
  return null;
}

const deployable = (files) => files.some((f) => !f.endsWith('.md') && !f.startsWith('docs/'));

/** Pure decision. `served` null = staging did not say; `changed` null = the change list could not be made. */
export function stagingDue({ head, headAt, served, changed, deployRuns, proofRuns, holds, liveRun, load, cpuCount, now }) {
  const no = (why) => ({ due: false, why });
  if (served && head.startsWith(served)) return no(`staging already serves the head of main (${head.slice(0, 12)})`);
  if (served && changed && !deployable(changed)) return no('only documents changed since the served sha');
  const quiet = now - Date.parse(headAt);
  if (!(quiet >= QUIET_MS)) return no(`main moved ${Math.floor(quiet / 60_000)} min ago; needs ${QUIET_MS / 60_000} quiet minutes`);
  const held = activeHold(holds, now);
  if (held) return no(held);
  const proof = proofRuns.find((r) => BUSY.has(r.status));
  if (proof) return no(`release check running: ${proof.name} ${proof.html_url ?? ''}`.trim());
  if (liveRun !== false) return no(liveRun === true ? 'a staging data run is live' : 'cannot tell whether a data run is live');
  if (deployRuns.some((r) => BUSY.has(r.status))) return no('a deploy is already queued or running');
  if (load >= cpuCount) return no(`box load ${load.toFixed(2)} is at or above its ${cpuCount} CPUs`);
  // Any conclusion counts: a success that leaves the served sha unreadable must not redeploy every 10 minutes.
  const tries = deployRuns.filter((r) => r.head_sha === head && r.status === 'completed' && !r.head_branch?.startsWith('release/'));
  if (tries.length >= MAX_DEPLOYS_PER_HEAD) return no(`${tries.length} deploys of ${head.slice(0, 12)} already ran and staging does not serve it: fix the cause or deploy by hand`);
  if (tries.some((r) => now - Date.parse(r.updated_at) < RETRY_AFTER_MS)) return no(`a deploy of ${head.slice(0, 12)} ran under an hour ago`);
  return { due: true, why: `main ${head.slice(0, 12)} quiet for ${Math.floor(quiet / 60_000)} min; staging serves ${served ? served.slice(0, 12) : 'an unreadable sha'}` };
}

// ---- collectors (VPS only) ----

const REPO = process.env.STAGING_WINDOW_REPO || 'abhayla/IPODhan';
// install-order-ok: runs the gh binary on the VPS; no test reaches it
const gh = (path) => JSON.parse(execFileSync(process.env.GH_BIN || 'gh', ['api', `repos/${REPO}/${path}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 }));

async function servedSha() {
  let port = '3000';
  try {
    port = /^PORT=(\d+)/m.exec(readFileSync('/var/www/ipodhan/shared/env/staging/web.env.local', 'utf8'))?.[1] ?? port;
  } catch { /* the public endpoint below is the second read */ }
  for (const url of [`http://127.0.0.1:${port}/api/version`, `https://staging.ipodhan.com/api/version?cb=${Date.now()}`]) {
    try {
      const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(10_000) });
      const j = await res.json();
      const sha = j?.data?.sha ?? j?.sha;
      if (res.ok && /^[0-9a-f]{7,40}$/.test(sha ?? '')) return sha;
    } catch (err) {
      console.error(`served sha not read from ${url}: ${err.cause?.code ?? err.message}`);
    }
  }
  return null;
}

// The same pattern the deploy refuses on (live_cron_wake_pids in deploy-linux.sh), for the staging slot.
function liveDataRun() {
  const link = process.env.STAGING_CURRENT_LINK || '/var/www/ipodhan/current-staging';
  try {
    // install-order-ok: pgrep, a system binary
    execFileSync('pgrep', ['-f', `${link}/(scripts/[s]craper-wake[.]sh|[^ ]*node_modules/[t]sx/dist/)`], { stdio: 'ignore' });
    return true;
  } catch (err) {
    return err.status === 1 ? false : null;
  }
}

const openHolds = () => gh(`issues?state=open&labels=${HOLD_LABEL}&per_page=30`);

async function main(argv) {
  // --hold-only: the manual button asks just this (a human has already decided about quiet time and load).
  if (argv.includes('--hold-only')) {
    const held = activeHold(openHolds(), Date.now());
    console.log(held ? `HELD: ${held}` : 'no staging hold');
    process.exit(held ? 1 : 0);
  }
  const main_ = gh('commits/main');
  const head = main_.sha;
  const served = await servedSha();
  let changed = null;
  if (served && !head.startsWith(served)) {
    try {
      const files = gh(`compare/${served}...${head}`).files ?? [];
      // The compare API cuts the list at 300 files: a cut list is treated as deployable.
      changed = files.length && files.length < 300 ? files.map((f) => f.filename) : null;
    } catch (err) {
      console.error(`change list not read: ${err.message.split('\n')[0]}`);
    }
  }
  const runs = (workflow) => gh(`actions/workflows/${workflow}/runs?per_page=30`).workflow_runs;
  const decision = stagingDue({
    head,
    headAt: main_.commit.committer.date,
    served,
    changed,
    deployRuns: runs('deploy-linux.yml'),
    proofRuns: PROOF_WORKFLOWS.flatMap(runs),
    holds: openHolds(),
    liveRun: liveDataRun(),
    load: loadavg()[1],
    cpuCount: cpus().length,
    now: Date.now(),
  });
  console.log(`${decision.due ? 'DUE' : 'NOT DUE'}: ${decision.why}`);
  process.exit(decision.due ? 0 : 1);
}

// Real paths on both sides: cron reaches this file through the current-staging symlink.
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
