#!/usr/bin/env node
// Last step of the "Review lines" job, the only required check on main. Without it auto-merge
// fires while Lint/type-check/unit tests are still running (PRs 2014, 2083).
// It lives inside that job because a new required check needs a repository settings change, and a
// path-filtered workflow cannot be required (a PR it skips would wait forever).
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const SELF = '.github/workflows/review-gate.yml';
// Has no path filter, so its run exists on every PR head: its absence means runs are not created yet.
const ALWAYS_RUNS = '.github/workflows/secret-scan.yml';
// doc-reader-accuracy.yml puts this in a draft run's name: its reader shards were skipped, so its green says nothing.
export const DRAFT_SKIP_MARK = '[draft: reader shards not run]';
const OK = new Set(['success', 'skipped', 'neutral']);
const GRACE_MS = 60_000;
const RETRY_MS = 15_000;
const MAX_API_ERRORS = 5;

export function evaluate(runs) {
  const newest = new Map();
  // A concurrency group can cancel the HIGHER id and keep the lower one. A cancelled run says nothing when another run
  // of the same workflow was still alive after it ended.
  const outlived = (r) => r.conclusion === 'cancelled'
    && runs.some((o) => o.workflow_id === r.workflow_id && o.conclusion !== 'cancelled' && Date.parse(o.updated_at) > Date.parse(r.updated_at));
  for (const r of runs) {
    if (r.path === SELF || outlived(r)) continue;
    if (!newest.has(r.workflow_id) || newest.get(r.workflow_id).id < r.id) newest.set(r.workflow_id, r);
  }
  const all = [...newest.values()];
  const bad = all.filter((r) => r.status === 'completed' && !OK.has(r.conclusion));
  if (bad.length) return { state: 'fail', detail: bad.map((r) => `${r.name}: ${r.conclusion}`).join('; ') };
  const open = all.filter((r) => r.status !== 'completed');
  if (open.length) return { state: 'wait', detail: open.map((r) => `${r.name}: ${r.status}`).join('; ') };
  const draftOnly = all.filter((r) => r.display_title?.includes(DRAFT_SKIP_MARK));
  if (draftOnly.length) return { state: 'wait', detail: draftOnly.map((r) => `${r.name}: reader shards not run (draft run)`).join('; ') };
  if (!all.some((r) => r.path === ALWAYS_RUNS)) return { state: 'wait', detail: 'no secret scan run for this head yet' };
  return { state: 'pass', detail: all.map((r) => `${r.name}: ${r.conclusion}`).join('; ') };
}

// One reading, no waiting for checks: an unfinished check fails the job ("not passed yet") and frees the runner.
// review-rerun.yml re-runs this job when the other workflows finish, and it reads everything again.
export async function checkOnce({ fetchRuns, sleep, log }) {
  await sleep(GRACE_MS);
  for (let errors = 1; ; errors += 1) {
    try {
      const result = evaluate(await fetchRuns());
      if (result.state !== 'wait') return result;
      return { state: 'fail', detail: `NOT PASSED YET, waiting for: ${result.detail}. "Review lines" re-runs by itself when they finish` };
    } catch (err) {
      if (errors >= MAX_API_ERRORS) return { state: 'fail', detail: `cannot read workflow runs: ${err.message}` };
      log(`read failed, retrying: ${err.message}`);
      await sleep(RETRY_MS);
    }
  }
}

export function fetchHeadRuns(repo, sha) {
  const out = execFileSync('gh', ['api', `repos/${repo}/actions/runs?head_sha=${sha}&event=pull_request&per_page=100`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(out).workflow_runs;
}

async function main() {
  const { REPO, HEAD_SHA } = process.env;
  if (!REPO || !HEAD_SHA) throw new Error('REPO and HEAD_SHA are required');
  const result = await checkOnce({ fetchRuns: async () => fetchHeadRuns(REPO, HEAD_SHA), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), log: console.log });
  console.log(`${result.state === 'pass' ? 'PASS' : 'FAIL'}: ${result.detail}`);
  if (result.state !== 'pass') {
    console.log('A red or unfinished check blocks the merge.');
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
