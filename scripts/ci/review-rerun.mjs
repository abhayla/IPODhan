#!/usr/bin/env node
// Row E-ci-runner-queue: "Review lines" no longer sleeps on a runner while other checks run. This re-runs it once
// they have all finished green. It decides nothing about merging: the re-run job reads everything again itself.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { SELF, evaluate, fetchHeadRuns } from './wait-for-pr-checks.mjs';

const POLL_MS = 20_000;
const MAX_POLLS = 15;

export function plan(runs, openPrHeads, sha) {
  const checks = evaluate(runs);
  if (checks.state !== 'pass') return { action: 'skip', why: `checks are not all green: ${checks.detail}` };
  // Re-running the gate of an old head would cancel the current head's gate (one concurrency group per PR).
  if (!openPrHeads.includes(sha)) return { action: 'skip', why: 'no open PR has this commit as its head' };
  const gate = runs.filter((r) => r.path === SELF).sort((a, b) => b.id - a.id)[0];
  if (!gate) return { action: 'skip', why: 'no Review gate run for this head' };
  // A gate that has not started reads the checks after this moment, so it needs no re-run.
  if (gate.status === 'in_progress') return { action: 'poll', why: 'the gate is still running' };
  if (gate.status !== 'completed') return { action: 'skip', why: 'the gate has not started yet' };
  if (gate.conclusion === 'success') return { action: 'skip', why: 'the gate already passed' };
  return { action: 'rerun', id: gate.id, why: `the gate ended ${gate.conclusion} and every check is now green` };
}

export async function rerunGate({ fetchRuns, fetchOpenPrHeads, rerun, sha, sleep, log }) {
  for (let i = 0; i < MAX_POLLS; i += 1) {
    const step = plan(await fetchRuns(), await fetchOpenPrHeads(), sha);
    log(`${step.action}: ${step.why}`);
    if (step.action === 'rerun') await rerun(step.id);
    if (step.action !== 'poll') return step.action;
    await sleep(POLL_MS);
  }
  throw new Error('the Review gate run is still running; re-run "Review lines" by hand if it ends red');
}

async function main() {
  const { REPO, HEAD_SHA } = process.env;
  if (!REPO || !HEAD_SHA) throw new Error('REPO and HEAD_SHA are required');
  const gh = (args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  await rerunGate({
    sha: HEAD_SHA,
    fetchRuns: async () => fetchHeadRuns(REPO, HEAD_SHA),
    fetchOpenPrHeads: async () => JSON.parse(gh([`repos/${REPO}/commits/${HEAD_SHA}/pulls`])).filter((p) => p.state === 'open').map((p) => p.head.sha),
    rerun: async (id) => { gh(['-X', 'POST', `repos/${REPO}/actions/runs/${id}/rerun`]); },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: console.log,
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
