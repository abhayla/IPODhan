#!/usr/bin/env node
// The release checks, run once a night on main against the live version (row E-nightly-release-check, requirement
// 14.5), so a fault in one of our own checks is met at night and not while a release holds the test site.
// It builds no check of its own: it starts ci.yml, the pre-flight and the two browser lists (test.yml), runs
// release-brief.mjs --stage 1 --shadow over them, and turns what is red into ONE GitHub issue labelled night-check.
// It never asks the test site for anything, and it gives way to a release at work: no release run is busy when it
// starts, and it cancels only the runs it started itself when one begins. A hold on the test site with no busy run
// does not stop it: the one step on the server's runner (the pre-flight) is left out and named as not checked.
// No AI runs. It prints one line.
//
//   GH_TOKEN=... node scripts/ci/night-release-check.mjs     (GitHub Actions: test.yml, job night)
// Exit 0 = clean or skipped, 1 = red.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { activeHold, autoSha, HOLD_LABEL } from '../deploy/staging-due.mjs';
import { api, packResult, queueBusy } from './release-brief.mjs';
import { isAncestor } from './release-overlap.mjs';
import { fetchLists, incomplete } from './release-e2e-lists.mjs';

export const LABEL = 'night-check';
const PROD = 'https://ipodhan.com';
const BUSY = ['in_progress', 'queued', 'waiting', 'pending'];
const PREFLIGHT = 'Pre-flight (production settings and migration replay)';
const SIZE = 'Release size and reader split (D180)';

/** Every check a stage 1 brief writes. One that is gone from the brief is a fault in our checks, not a pass. */
export const EXPECTED_CHECKS = [
  'CI on the version', 'Live values: this version against live (D179)', PREFLIGHT,
  'Code tests on production and the candidate (D178)', 'Rollback', 'No GMP on public surfaces',
  'Tracker state names the live version', SIZE, 'Secret scan', 'Cherry-picked changes are the reviewed ones',
  'Changes without a review record', 'Reverted: in the history, not in the release', 'Overlapping files',
  'Migrations, in file order',
];

// These need a file only a release thread has (the repository is public, so no tracker file comes here). The two
// browser lists are compared below, so their check is not lost.
const NO_INPUT_AT_NIGHT = new Set([
  'Live values: this version against live (D179)', 'Tracker state names the live version',
  'Code tests on production and the candidate (D178)', 'Changes without a review record',
]);

/**
 * A release at work shows on GitHub as a run on a release branch or a run a person started. A hold on the test site
 * alone is not one: it can last a day while nothing runs (row E-night-check-under-hold).
 */
export function releaseRunning({ runs, ownRunId }) {
  const watched = /\/(release-brief|release-preflight|deploy-linux|test|ci|reference-diff-guard|audit-readings|scraper-run-now)\.yml$/;
  const run = runs.find((r) => String(r.id) !== String(ownRunId) && (r.head_branch?.startsWith('release/')
    // What the night run and the test site's own updates start is the bot's; a release thread starts runs as a person.
    || (r.event === 'workflow_dispatch' && r.triggering_actor?.type !== 'Bot' && watched.test(r.path ?? ''))));
  return run ? `${run.path?.split('/').pop()} is running on ${run.head_branch}: ${run.html_url}` : null;
}

/** 02:30 to 06:30 IST: after the 00:00 and 02:00 runs, and early enough to end before the 08:00 ones. */
export function inNightWindow(now) {
  const d = new Date(now + 330 * 60_000);
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
  return minute >= 150 && minute <= 390;
}

const some = (list) => `${list.slice(0, 3).join('; ')}${list.length > 3 ? ` (and ${list.length - 3} more)` : ''}`;

/** A test red on both versions is a known old failure (D178). Red only on main is what the night is for. */
export function browserFindings({ live, candidate }) {
  const out = [];
  for (const [side, list] of [['live', live], ['main', candidate]]) {
    const why = incomplete(list);
    if (why) out.push({ name: `Browser tests did not finish on the ${side} version`, cause: why });
  }
  const key = (r) => `${r.size} | ${r.name}`;
  const passing = new Set(live.results.filter((r) => r.status === 'passed' || r.status === 'flaky').map(key));
  const broken = candidate.results.filter((r) => (r.status === 'failed' || r.status === 'not-run') && passing.has(key(r))).map(key);
  if (broken.length) out.push({ name: `${broken.length} browser test(s) pass on live and fail on main`, cause: some(broken) });
  return out;
}

// A crashed script ends in stack frames; the line that says what broke is the one to show.
const causeOf = (c) => c.lines.flatMap((l) => l.split('\n')).filter((l) => l.trim() && !/^\s+at /.test(l)).slice(0, 3).join(' / ').slice(0, 400) || 'no detail';

export function briefFindings(checks, { skipped = [] } = {}) {
  const out = [];
  for (const name of EXPECTED_CHECKS) {
    if (!checks.some((c) => c.name === name)) out.push({ name: `Check missing from the brief: ${name}`, cause: 'the release script wrote no line for it' });
  }
  for (const c of checks) {
    if (skipped.includes(c.name) || !['FAIL', 'NOT RUN', 'INPUT MISSING'].includes(c.status)) continue;
    if (c.status === 'INPUT MISSING' && NO_INPUT_AT_NIGHT.has(c.name)) continue;
    // How much waits on main is a fact about the next release, not a fault in a check.
    if (c.name === SIZE && c.status === 'FAIL') continue;
    out.push({ name: `${c.name}: ${c.status}`, cause: causeOf(c) });
  }
  return out;
}

/**
 * One open issue holds the red points; it is written only when they change, and closed by a clean night. A point of
 * a check this night skipped stays: a night that did not look cannot clear it.
 */
export function issueAction({ open, findings: seen, runUrl, skipped = [] }) {
  const kept = [...(open?.body ?? '').matchAll(/^- \*\*(.+)\*\*\r?\n {2}(.*)$/gm)]
    .map(([, name, cause]) => ({ name, cause }))
    .filter((p) => skipped.some((s) => p.name.startsWith(`${s}:`)));
  const findings = [...seen, ...kept];
  const notChecked = skipped.length ? `, not checked: ${skipped.join('; ')}` : '';
  if (!findings.length) return open ? { op: 'close', comment: `Clean night${notChecked}: ${runUrl}` } : { op: 'none' };
  const points = findings.map((f) => `- **${f.name}**\n  ${f.cause}`).join('\n');
  const body = `${points}\n\nRun: ${runUrl}\nOpened by the night release check (scripts/ci/night-release-check.mjs).`;
  if (!open) return { op: 'create', title: `Night release check: ${findings[0].name}`.slice(0, 200), body };
  const names = (text) => (text.match(/^- \*\*.+\*\*$/gm) ?? []).join('\n');
  return names(open.body ?? '') === names(body) ? { op: 'none' } : { op: 'update', body, comment: `The red points changed: ${runUrl}` };
}

/** The repository is public: a cause that looks like a secret is withheld, the check's name stays. */
export function withoutSecrets(findings, env = process.env) {
  return findings.map((f) => {
    try {
      packResult(JSON.stringify(f), env);
      return f;
    } catch {
      return { name: f.name, cause: 'cause withheld: it looks like it holds a secret, read the run log' };
    }
  });
}

export async function report(findings, { call = api, runUrl, skipped }) {
  const open = (await call(`issues?state=open&labels=${LABEL}&per_page=10`)).find((i) => !i.pull_request) ?? null;
  const act = issueAction({ open, findings, runUrl, skipped });
  if (act.op === 'create') return (await call('issues', { method: 'POST', body: { title: act.title, body: act.body, labels: [LABEL] } })).number;
  if (act.comment) await call(`issues/${open.number}/comments`, { method: 'POST', body: { body: act.comment } });
  if (act.op === 'update') await call(`issues/${open.number}`, { method: 'PATCH', body: { body: act.body } });
  if (act.op === 'close') await call(`issues/${open.number}`, { method: 'PATCH', body: { state: 'closed' } });
  return open?.number ?? null;
}

// ---- the run ----

class Stopped extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const git = (...args) => spawnSync('git', args, { encoding: 'utf8' }).stdout.trim();

export function runner({ call = api, env = process.env, wait = sleep, clock = Date.now, live = servedSha, contains = isAncestor }) {
  const busyRuns = async () => (await Promise.all(BUSY.map(async (s) => (await call(`actions/runs?status=${s}&per_page=100`)).workflow_runs))).flat();
  const release = async () => releaseRunning({ runs: await busyRuns(), ownRunId: env.GITHUB_RUN_ID });
  // An automatic hold is a release candidate on the test site, and is over once live contains it.
  const held = async () => {
    const holds = await call(`issues?state=open&labels=${HOLD_LABEL}&per_page=30`);
    const served = holds.some(autoSha) ? await live() : null;
    return activeHold(holds.filter((i) => !autoSha(i) || !contains(autoSha(i), served)), clock());
  };
  const started = [];

  async function cancelStarted() {
    for (const id of started) {
      try {
        await call(`actions/runs/${id}/cancel`, { method: 'POST' });
      } catch {
        // A run that has ended refuses the cancel.
      }
    }
  }

  async function giveWay() {
    const why = await release();
    if (!why) return;
    await cancelStarted();
    throw new Stopped(why);
  }

  async function start(workflow, ref, inputs, sha) {
    const list = async () => (await call(`actions/workflows/${workflow}/runs?event=workflow_dispatch&per_page=20`)).workflow_runs;
    const before = new Set((await list()).map((r) => r.id));
    await giveWay();
    // A run of a newer main would not be of the version these checks read.
    const at = (await call(`commits/${encodeURIComponent(ref)}`)).sha;
    if (workflow !== 'test.yml' && at !== sha) throw new Stopped(`${ref} moved to ${String(at).slice(0, 12)} since the checkout`);
    await call(`actions/workflows/${workflow}/dispatches`, { method: 'POST', body: { ref, inputs } });
    for (let i = 0; i < 40; i += 1) {
      await wait(6000);
      // Only a run the bot started is ours to cancel.
      const run = (await list()).find((r) => !before.has(r.id) && r.triggering_actor?.type === 'Bot' && (workflow === 'test.yml' || r.head_sha === sha));
      if (run) {
        started.push(run.id);
        return run.id;
      }
      await giveWay();
    }
    throw new Error(`${workflow}: the run started at ${String(ref)} never appeared for ${sha.slice(0, 12)}`);
  }

  async function ended(ids, minutes) {
    const until = clock() + minutes * 60_000;
    for (;;) {
      const runs = await Promise.all(ids.map((id) => call(`actions/runs/${id}`)));
      if (runs.every((r) => r.status === 'completed')) return runs;
      await giveWay();
      if (clock() > until) {
        await cancelStarted();
        throw new Error(`not ended after ${minutes} min: ${runs.filter((r) => r.status !== 'completed').map((r) => r.html_url).join(', ')}`);
      }
      await wait(60_000);
    }
  }

  // The pre-flight is the one run that uses the server's runner, so it waits for that queue to be empty.
  async function serverFree(minutes = 20) {
    const server = /\/(deploy-linux|release-preflight|audit-readings|provenance-readings)\.yml$/;
    const until = clock() + minutes * 60_000;
    while (queueBusy((await busyRuns()).filter((r) => server.test(r.path ?? '')))) {
      if (clock() > until) return false;
      await giveWay();
      await wait(60_000);
    }
    return true;
  }

  return { release, held, giveWay, start, ended, serverFree, cancelStarted, started };
}

async function servedSha() {
  const res = await fetch(`${PROD}/api/version?cb=${Date.now()}`, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(30_000) });
  const j = await res.json();
  const sha = git('rev-parse', `${j?.data?.sha ?? j?.sha}^{commit}`);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`${PROD}/api/version names no commit of this repository`);
  return sha;
}

/** The stage 1 brief, in shadow: it reads the runs started here and starts, records and frees nothing. */
function stage1Brief({ head, ref, out }) {
  const brief = spawnSync('node', ['scripts/ci/release-brief.mjs', '--stage', '1', '--shadow', '--candidate', head, '--ref', ref, '--out', join(out, 'brief')], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 20 * 60_000 });
  const file = join(out, 'brief', 'checks.json');
  if (!existsSync(file)) throw new Error(`exit ${brief.status}: ${String(brief.stderr).trim().slice(-400)}`);
  return JSON.parse(readFileSync(file, 'utf8')).checks;
}

export async function check(night, { env = process.env, git: run = git, live: served = servedSha, lists = fetchLists, brief = stage1Brief } = {}) {
  const head = run('rev-parse', 'HEAD');
  const live = await served();
  const ref = env.GITHUB_REF_NAME || 'main';
  const out = mkdtempSync(join(tmpdir(), 'night-'));
  const notChecked = [];
  const ids = [await night.start('ci.yml', ref, {}, head)];
  // The pre-flight is the one step on the server's runner, which a release holding the test site may need any moment.
  const holdWhy = async () => {
    const hold = await night.held();
    return hold && `a release holds the test site: ${hold}`;
  };
  let why = await holdWhy();
  if (!why && !(await night.serverFree())) why = 'the server queue stayed busy';
  why ||= await holdWhy(); // the wait for the queue can be long
  if (why) notChecked.push({ name: PREFLIGHT, why });
  else ids.push(await night.start('release-preflight.yml', ref, { slot: 'prod' }, head));
  const browser = await night.start('test.yml', 'main', { candidate: head, live }, head);
  await night.ended([...ids, browser], 160);

  const findings = [];
  try {
    findings.push(...browserFindings(lists({ runId: String(browser), candidate: head, live, out })));
  } catch (err) {
    findings.push({ name: 'Browser test lists could not be read', cause: err.message.slice(0, 400) });
  }
  const skipped = notChecked.map((c) => c.name);
  // With nothing waiting on main there is no pull request to scan, which the release script reads as a failure.
  if (head === live) skipped.push('Secret scan');
  try {
    findings.push(...briefFindings(await brief({ head, ref, out }), { skipped }));
  } catch (err) {
    findings.push({ name: 'The release script could not build the brief', cause: err.message });
  }
  return { findings, notChecked, what: `${head.slice(0, 12)} against live ${live.slice(0, 12)}` };
}

export async function main(env = process.env, { night = runner({ env }), run = check, call = api, log = console.log, now = Date.now(), wait = sleep } = {}) {
  if (!env.GH_TOKEN) throw new Error('GH_TOKEN is needed');
  // A night without a result ends the run as cancelled, so the staleness watch never counts it as a check.
  const noResult = async (line) => {
    log(line);
    await call(`actions/runs/${env.GITHUB_RUN_ID}/cancel`, { method: 'POST' });
    await wait(60_000);
    return 0;
  };
  if (env.GITHUB_EVENT_NAME === 'schedule' && !inNightWindow(now)) {
    return noResult('Night release check: skipped, GitHub started it outside 02:30 to 06:30 IST');
  }
  const runUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
  let result;
  try {
    await night.giveWay();
    result = await run(night, { env });
    await night.giveWay(); // what a release changed under the checks is not a fault of theirs
  } catch (err) {
    if (err instanceof Stopped) {
      return noResult(`Night release check: stopped without a result (${err.message})`);
    }
    await night.cancelStarted();
    result = { findings: [{ name: 'The night check itself could not run', cause: `${err.message}${err.cause ? ` (${err.cause.code ?? err.cause.message})` : ''}`.slice(0, 400) }], what: 'not finished' };
  }
  const findings = withoutSecrets(result.findings, env);
  const skipped = result.notChecked ?? [];
  const issue = await report(findings, { call, runUrl, skipped: skipped.map((c) => c.name) });
  const missed = skipped.map((c) => `${c.name} (${c.why})`).join('; ');
  if (!findings.length) log(`Night release check: clean, ${missed ? `not checked: ${missed}; ` : ''}${result.what}`);
  else log(`Night release check: ${findings.length} red point(s), ${result.what}, issue #${issue}: ${findings.map((f) => f.name).join('; ')}${missed ? `. Not checked: ${missed}` : ''}`);
  return findings.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then((code) => process.exit(code), (err) => {
    console.log(`Night release check: could not report: ${err.message}`);
    process.exit(1);
  });
}
