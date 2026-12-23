#!/usr/bin/env node
// Last step of the "Review lines" job, the only required check on main. Without it auto-merge
// fires while Lint/type-check/unit tests are still running (PRs 2014, 2083).
// It lives inside that job because a new required check needs a repository settings change, and a
// path-filtered workflow cannot be required (a PR it skips would wait forever).
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SELF = '.github/workflows/review-gate.yml';
// Has no path filter, so its run exists on every PR head: its absence means runs are not created yet.
const ALWAYS_RUNS = '.github/workflows/secret-scan.yml';
const OK = new Set(['success', 'skipped', 'neutral']);
const GRACE_MS = 60_000;
const POLL_MS = 60_000;
const DEADLINE_MS = 170 * 60_000; // above doc-reader-accuracy.yml's 150-minute job timeout
const MAX_API_ERRORS = 5;

export function evaluate(runs) {
  const newest = new Map();
  for (const r of runs) {
    if (r.path === SELF) continue;
    if (!newest.has(r.workflow_id) || newest.get(r.workflow_id).id < r.id) newest.set(r.workflow_id, r);
  }
  const all = [...newest.values()];
  const bad = all.filter((r) => r.status === 'completed' && !OK.has(r.conclusion));
  if (bad.length) return { state: 'fail', detail: bad.map((r) => `${r.name}: ${r.conclusion}`).join('; ') };
  const open = all.filter((r) => r.status !== 'completed');
  if (open.length) return { state: 'wait', detail: open.map((r) => `${r.name}: ${r.status}`).join('; ') };
  if (!all.some((r) => r.path === ALWAYS_RUNS)) return { state: 'wait', detail: 'no secret scan run for this head yet' };
  return { state: 'pass', detail: all.map((r) => `${r.name}: ${r.conclusion}`).join('; ') };
}

export async function waitForChecks({ fetchRuns, now, sleep, log }) {
  const start = now();
  let errors = 0;
  let last = 'no reading yet';
  await sleep(GRACE_MS);
  while (now() - start < DEADLINE_MS) {
    try {
      const result = evaluate(await fetchRuns());
      errors = 0;
      if (result.state !== 'wait') return result;
      if (result.detail !== last) log(`waiting: ${result.detail}`);
      last = result.detail;
    } catch (err) {
      if (++errors >= MAX_API_ERRORS) return { state: 'fail', detail: `cannot read workflow runs: ${err.message}` };
      log(`read failed, retrying: ${err.message}`);
    }
    await sleep(POLL_MS);
  }
  return { state: 'fail', detail: `still unfinished after ${DEADLINE_MS / 60_000} minutes: ${last}` };
}

async function main() {
  const { REPO, HEAD_SHA } = process.env;
  if (!REPO || !HEAD_SHA) throw new Error('REPO and HEAD_SHA are required');
  const fetchRuns = async () => {
    const out = execFileSync('gh', ['api', `repos/${REPO}/actions/runs?head_sha=${HEAD_SHA}&event=pull_request&per_page=100`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(out).workflow_runs;
  };
  const result = await waitForChecks({ fetchRuns, now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), log: console.log });
  console.log(`${result.state === 'pass' ? 'PASS' : 'FAIL'}: ${result.detail}`);
  if (result.state !== 'pass') {
    console.log('A red or unfinished check blocks the merge. After fixing or re-running it, re-run this job.');
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
