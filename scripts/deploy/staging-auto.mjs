#!/usr/bin/env node
// Brings the test site to the head of main, started by .github/workflows/staging-auto.yml (no server timer, no gh
// login on the box). Also opens and closes the release hold around manual deploys (deploy-linux.yml).
//   staging-auto.mjs update            on the box's runner: dispatch a test-site deploy when due, alert when missed
//   staging-auto.mjs watch             on any runner: alert only, for the day the box's runner is down
//   staging-auto.mjs hold before|after with SLOT, DEPLOY_SHA and (after) DEPLOY_RESULT
import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { fileURLToPath } from 'node:url';
import { activeHold, api, contains, guard, guardFacts, liveDataRun, runs, stagingDue, HOLD_LABEL, MAX_HOLD_MS, QUIET_MS } from './staging-due.mjs';

export const SKIP_QUIET_AFTER_MS = 15 * 60 * 1000;
export const ALERT_AFTER_MS = 30 * 60 * 1000;
export const WATCH_ALERT_AFTER_MS = 60 * 60 * 1000;
export const RETRY_FOR_MS = 2 * 60 * 60 * 1000;
export const MISSED_LABEL = 'staging-missed-update';

/** Time of the oldest merge on main's own line that the site lacks. `commits`: compare served...head. */
export function behindSince(commits, head) {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  let oldest = null;
  for (let c = bySha.get(head); c; c = bySha.get(c.parents[0]?.sha)) oldest = c;
  return oldest ? Date.parse(oldest.commit.committer.date) : null;
}

/** When the last hold ended, by being closed or by its time running out. The alert and retry limits start there. */
export function holdEnded(holds, now) {
  const ends = holds.map((i) => {
    if (i.closed_at) return Date.parse(i.closed_at);
    return activeHold([i], now) ? NaN : Math.min(Date.parse(i.created_at) + MAX_HOLD_MS, Date.parse(/^\s*until:\s*(\S+)/im.exec(i.body ?? '')?.[1] ?? '') || Infinity);
  });
  return Math.max(0, ...ends.filter((t) => t <= now));
}

/** What to do now. state: current | held | dispatch | wait. */
export function plan({ since, freedAt = 0, queueRuns, deployRuns, headAt, now, ...facts }) {
  const age = now - Math.max(since, freedAt);
  const waited = now - since >= Math.max(SKIP_QUIET_AFTER_MS, QUIET_MS);
  const got = stagingDue({ ...facts, now, headAt: waited ? new Date(since).toISOString() : headAt, deployRuns: [...deployRuns, ...queueRuns] });
  const current = facts.served && (facts.head.startsWith(facts.served) || (facts.changed && facts.changed.every((f) => f.endsWith('.md') || f.startsWith('docs/'))));
  if (current) return { state: 'current', why: got.why, alert: false, again: false };
  const block = guard({ ...facts, now });
  // A release check ends by itself, so keep looking; a hold or a candidate restarts this when it is closed.
  if (block && !block.undecided) return { state: 'held', why: block.why, alert: false, again: block.why.startsWith('release check') && age < RETRY_FOR_MS };
  const state = got.due ? 'dispatch' : 'wait';
  return { state, why: got.why, alert: state === 'wait' && age > ALERT_AFTER_MS, again: age < RETRY_FOR_MS };
}

const autoSha = (issue) => /^auto-sha:\s*([0-9a-f]{40})\s*$/m.exec(issue.body ?? '')?.[1] ?? null;

/**
 * The release hold around a deploy. A test-site deploy that names a ref, or runs on a branch other than main, is a
 * candidate (a release branch can start at main's own head): hold before it lands. It ends when it goes live, when main's head goes back on the test site, when a newer candidate replaces
 * it, or when its own deploy fails. A hold a person opened (no auto-sha line) is never closed here.
 */
export function settle({ phase, slot, sha, isMain, ok, holds, contained = () => false }) {
  const mine = holds.filter(autoSha);
  const numbers = (list) => list.map((i) => i.number);
  if (phase === 'before') return { open: slot === 'staging' && !isMain && !mine.some((i) => autoSha(i) === sha), close: [] };
  if (slot === 'prod') return { open: false, close: ok ? numbers(mine.filter((i) => contained(autoSha(i)))) : [] };
  if (!ok) return { open: false, close: numbers(mine.filter((i) => autoSha(i) === sha)) };
  return { open: false, close: numbers(mine.filter((i) => isMain || autoSha(i) !== sha)) };
}

// ---- collectors and writes ----

const say = (line) => {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
};
const output = (name, value) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
const openIssues = (label) => api(`issues?state=open&labels=${label}&per_page=30`);
const closeIssue = async (number, why) => {
  await api(`issues/${number}/comments`, { method: 'POST', body: { body: why } });
  await api(`issues/${number}`, { method: 'PATCH', body: { state: 'closed' } });
  say(`closed issue #${number}: ${why}`);
};

async function notify(title, body) {
  const { NOTIFIER_URL: url, NOTIFIER_KEY: key } = process.env;
  if (!url || !key) return say('NOTIFIER_URL/NOTIFIER_KEY not set: the alert is the GitHub issue only');
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/notify`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': key }, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ project: 'ipodhan', severity: 'P2', type: 'deploy', title, body, dedupeKey: title }),
    });
    say(`Notifier HTTP ${res.status}`);
  } catch (err) {
    say(`Notifier not reached: ${err.cause?.code ?? err.message}`);
  }
}

// One open issue per missed spell: a second run finds it and says nothing.
async function raise(head, why) {
  const open = await openIssues(MISSED_LABEL);
  if (open.length) return say(`already alerted: issue #${open[0].number}`);
  const title = `test site has not taken main ${head.slice(0, 12)}`;
  const body = `A merge is older than the 30-minute limit and the test site does not serve it.\nReason now: ${why}\nThis issue closes by itself when the site catches up.`;
  const made = await api('issues', { method: 'POST', body: { title, body, labels: [MISSED_LABEL] } });
  say(`ALERT: issue #${made.number}`);
  await notify(title, `${body}\n${made.html_url}`);
}

// Every workflow that shares the test site's deploy queue: GitHub keeps one waiting run there, so a new one cancels it.
function queueWorkflows(dir = '.github/workflows') {
  return new Set(readdirSync(dir).filter((f) => /^\s*group:\s*deploy-linux-/m.test(readFileSync(`${dir}/${f}`, 'utf8'))).map((f) => `.github/workflows/${f}`));
}

async function facts() {
  const main = await api('commits/main');
  const head = main.sha;
  const base = await guardFacts();
  const headAt = main.commit.committer.date;
  let changed = null;
  let since = Date.parse(headAt);
  if (base.served && !head.startsWith(base.served)) {
    try {
      const diff = await api(`compare/${base.served}...${head}`);
      // The compare API cuts the list at 300 files: a cut list is treated as deployable.
      changed = diff.files?.length && diff.files.length < 300 ? diff.files.map((f) => f.filename) : null;
      since = behindSince(diff.commits ?? [], head) ?? since;
    } catch (err) {
      say(`change list not read: ${err.message.split('\n')[0]}`);
    }
  }
  const shared = queueWorkflows();
  const queued = (await Promise.all(['queued', 'in_progress', 'waiting', 'pending', 'requested'].map((s) => api(`actions/runs?status=${s}&per_page=100`)))).flatMap((r) => r.workflow_runs);
  const closed = await api(`issues?state=closed&labels=${HOLD_LABEL}&sort=updated&per_page=10`);
  const freedAt = holdEnded([...base.holds, ...closed], base.now);
  return { ...base, head, headAt, since, freedAt, changed, queueRuns: queued.filter((r) => shared.has(r.path)) };
}

async function update() {
  const f = await facts();
  const got = plan({ ...f, deployRuns: await runs('deploy-linux.yml'), liveRun: liveDataRun(), load: loadavg()[1], cpuCount: cpus().length });
  say(`${got.state.toUpperCase()}: ${got.why}`);
  if (got.state === 'dispatch') {
    await api('actions/workflows/deploy-linux.yml/dispatches', { method: 'POST', body: { ref: 'main', inputs: { slot: 'staging', mode: 'window' } } });
    say('dispatched deploy-linux.yml slot=staging mode=window');
  }
  if (got.alert) await raise(f.head, got.why);
  if (got.state === 'current') for (const i of await openIssues(MISSED_LABEL)) await closeIssue(i.number, `the test site serves ${f.served.slice(0, 12)}`);
  output('again', got.again);
}

async function watch() {
  const f = await facts();
  const got = plan({ ...f, deployRuns: [], liveRun: false, load: 0, cpuCount: 1 });
  say(`${got.state.toUpperCase()}: ${got.why}`);
  if ((got.state === 'dispatch' || got.state === 'wait') && f.now - Math.max(f.since, f.freedAt) > WATCH_ALERT_AFTER_MS) await raise(f.head, got.why);
}

async function hold(phase) {
  const { SLOT: slot, DEPLOY_REF: ref, DEPLOY_RESULT: result } = process.env;
  // The same commit the deploy takes: the ref input, or the commit this run is on.
  const rev = (name) => execFileSync('git', ['rev-parse', '--verify', '--quiet', `${name}^{commit}`], { encoding: 'utf8' }).trim();
  // origin/ first: the box's shared workspace can hold a stale local branch of the same name.
  let sha;
  try {
    sha = rev(ref ? `origin/${ref}` : process.env.GITHUB_SHA);
  } catch {
    sha = rev(ref);
  }
  const isMain = ref === 'main' || (!ref && process.env.GITHUB_REF === 'refs/heads/main');
  const holds = await openIssues(HOLD_LABEL);
  const inProd = new Map();
  if (slot === 'prod') for (const s of holds.map(autoSha).filter(Boolean)) inProd.set(s, (await contains(sha, s)) === true);
  const got = settle({ phase, slot, sha, isMain, ok: result === 'success', holds, contained: (s) => inProd.get(s) === true });
  if (got.open) {
    const until = new Date(Date.now() + MAX_HOLD_MS).toISOString();
    const run = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
    const body = `until: ${until}\nauto-sha: ${sha}\nOpened by ${run}. Close this issue to let the test site follow main again.`;
    const made = await api('issues', { method: 'POST', body: { title: `staging hold: ${sha.slice(0, 12)}`, body, labels: [HOLD_LABEL] } });
    say(`hold opened: issue #${made.number} until ${until}`);
  }
  for (const n of got.close) await closeIssue(n, slot === 'prod' ? `${sha.slice(0, 12)} is live` : `the test-site deploy of ${sha.slice(0, 12)} ${result}`);
  // Closing with the workflow token starts no workflow by itself.
  if (got.close.length) await api('actions/workflows/staging-auto.yml/dispatches', { method: 'POST', body: { ref: 'main' } });
}

async function main([command, phase]) {
  if (command === 'update') return update();
  if (command === 'watch') return watch();
  if (command === 'hold' && (phase === 'before' || phase === 'after')) return hold(phase);
  throw new Error('usage: staging-auto.mjs update | watch | hold before|after');
}

function runDirectly() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (runDirectly()) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`${err.message.split('\n')[0]} ${err.cause?.code ?? err.cause?.message ?? ''}`);
    process.exit(2);
  });
}
