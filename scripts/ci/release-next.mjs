#!/usr/bin/env node
// Requirement 14.2: when finished fixes wait and no release is being prepared, fix the version, list its fixes and
// start the checks that need no test site. It never deploys and never cuts a branch; going live stays behind the
// release review. Run by staging-auto.yml.
//   STAGING_GUARD_TOKEN=... node scripts/ci/release-next.mjs [--dry-run]
// History is not worked out. Any take-out or put-back, or a commit no merged PR made, between live and main stops it.
// The prepared release is one open issue labelled release-preparing. It is closed by itself once the version is
// live; a person closes it to give the version up.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { activeHold, api as github, contains, HOLD_LABEL, runs, version as servedVersion } from '../deploy/staging-due.mjs';
import { capped, judgeCi, sizeOfRelease } from './release-brief.mjs';
import { closedPullsSince, hasOpusPass, isAncestor, isExemptBody, pullsInRelease, readCommits, releaseShas, releaseSinceIso } from './release-overlap.mjs';
import { pickedFrom } from './release-picks.mjs';
import { groupMembers } from './release-reviews.mjs';

export const RECORD_LABEL = 'release-preparing';
export const ALERT_LABEL = 'release-stopped';
const RELEASE_BRANCH = /^release\/prod-/;
const CHECK_WORKFLOWS = ['release-brief.yml', 'release-preflight.yml'];

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const lines = (text) => text.split('\n').filter(Boolean);

// What a commit message says when it takes a change out or puts one back. A false stop is fine, a miss is not.
const SUBJECT = /^(revert|reapply|reland|re-land)\b/i;
const TRAILER = /^\s*(this )?reverts\b.*(#\d+|\b[0-9a-f]{7,40}\b)/i;
const NO_TARGET_NEEDED = /\bleaves the release\b|\bout of (main|the release|this release)\b/i;
const VERB = /\brevert(s|ed|ing)?\b|\btak(e|es|en|ing)\b.*\bout\b|\bput(s|ting)?\b.*\bback\b|\breappl|\bre-?land/i;
// A PR number, or a sha (it holds a digit, so that a word such as "defaced" is none).
const NAMES = /#\d+|\bPR \d+|\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/;

/** The commits that take something out or put it back. */
export function movesIn(commits) {
  return commits.filter(({ message }) => {
    const all = message.split('\n');
    // A squash subject ends in its own "(#123)", which names nothing.
    const bare = all.map((l) => l.replace(/\s*\(#\d+\)\s*$/, ''));
    return SUBJECT.test(all[0]) || all.some((l) => TRAILER.test(l)) || bare.some((l) => NO_TARGET_NEEDED.test(l) || (VERB.test(l) && NAMES.test(l)));
  });
}

const commitsBetween = (cwd, prodSha, head) =>
  git(cwd, ['log', '--format=%x00%H%x01%B', `${prodSha}..${head}`])
    .split('\0')
    .slice(1)
    .map((block) => {
      const [sha, message] = block.split('\x01');
      return { sha, message: message.trim() };
    });

const changedFrom = (cwd, a, b) => lines(git(cwd, ['diff', '--name-only', '--no-renames', a, b]));

const hasReviewLine = (body) => hasOpusPass(body) || isExemptBody(body) || /^\s*Review:\s*SCRIPT\s*@/im.test(body ?? '');

/**
 * The newest commit on main's own line that may ship next: at most 10 fixes and a document reader change alone (the
 * release brief's own size check), with every live change in it. {version, fixes, reader, waiting, blocked, stopped}.
 * `stopped` = no version is chosen and the coordinator is told.
 */
export function pickVersion({ prodSha, head, pulls, cwd = process.cwd() }) {
  const trunk = readCommits(prodSha, head, cwd);
  const sizeAt = (candidate) => {
    const got = sizeOfRelease({ prodSha, candidate, pulls: pullsInRelease(pulls, releaseShas(prodSha, candidate, cwd)), cwd });
    return { ...got, fixes: [...got.reader, ...got.other] };
  };
  const ordered = (ids) => [...ids].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const none = (blocked, waiting = [], stopped = false) => ({ version: null, fixes: [], reader: false, waiting, blocked, stopped });
  const all = trunk.length ? ordered(sizeAt(head).fixes) : [];
  const stop = (why) => none(`STOP: ${why}`, all, true);
  const short = (list) => capped(list.map((c) => c.slice(0, 12)), 15).join(', ');

  // A live release built by cherry-pick is not on main: the next version must hold the source of every pick.
  const sources = [];
  for (const sha of lines(git(cwd, ['rev-list', '--no-merges', `${head}..${prodSha}`]))) {
    const from = pickedFrom(git(cwd, ['log', '-1', '--format=%B', sha]));
    if (!from || !isAncestor(from, head, cwd)) return stop(`live commit ${sha.slice(0, 12)} is not on main: a version from main would take it away`);
    sources.push(from);
  }

  const moves = movesIn(commitsBetween(cwd, prodSha, head));
  if (moves.length) return stop(`take-out or put-back between live and main: ${short(moves.map((c) => c.sha))}`);
  // GitHub's word, not the subject's: a direct push can claim any number.
  const made = new Set(pulls.filter((p) => p.merged_at).map((p) => p.merge_commit_sha));
  const direct = trunk.filter((u) => !made.has(u.sha));
  if (direct.length) return stop(`no merged pull request made these commits: ${short(direct.map((u) => u.sha))}`);

  let best = null;
  let first = null;
  // Oldest first, so the list reads in merge order.
  for (const u of [...trunk].reverse()) {
    if (!sources.every((from) => isAncestor(from, u.sha, cwd))) continue;
    const got = sizeAt(u.sha);
    if (got.fixes.length) first ??= got;
    if (got.ok && got.fixes.length) best = { version: u.sha, ...got };
  }
  if (!best) return all.length ? stop(first ? first.lines.join('; ') : 'no commit on main holds every live change') : none(null);

  // A take-out with no words: the version changes a file that main's head holds again as live does.
  if (best.version !== head) {
    const atHead = new Set(changedFrom(cwd, prodSha, head));
    const gone = changedFrom(cwd, prodSha, best.version).filter((f) => !atHead.has(f));
    if (gone.length) return stop(`main has taken changes out of ${capped(gone, 10).join(', ')} since ${best.version.slice(0, 12)}`);
  }

  const inside = new Set(best.fixes);
  const covered = (n) => pulls.some((p) => (p.number === n || groupMembers(p.body).includes(n)) && hasReviewLine(p.body));
  const unread = best.fixes.filter((id) => !covered(Number(id.slice(1))));
  if (unread.length) return stop(`no review line: ${unread.join(', ')}`);
  return { version: best.version, fixes: ordered(best.fixes), reader: best.reader.length > 0, waiting: all.filter((id) => !inside.has(id)), blocked: null, stopped: false };
}

export const newestRun = (found) => [...found].sort((x, y) => Date.parse(y.created_at) - Date.parse(x.created_at))[0] ?? null;

/** null = no run (stage 1 runs it) or one the release brief would pass: old browser failures alone are not red (D178). */
export function ciOnVersion({ run, jobs = [], version }) {
  if (!run) return null;
  if (run.status !== 'completed') return { state: 'unfinished', url: run.html_url };
  return judgeCi({ run, jobs, candidate: version }).status === 'PASS' ? null : { state: 'red', url: run.html_url };
}

/** Why a release is already being prepared by someone, one line each. Empty = none. */
export function inHand({ now, holds, proofRuns, branches, prodTime, inProd }) {
  const reasons = [];
  const held = activeHold(holds, now);
  if (held) reasons.push(held);
  for (const r of proofRuns.filter((x) => x.status !== 'completed')) reasons.push(`release check running: ${r.name} ${r.html_url ?? ''}`.trim());
  // A branch older than the live commit was passed over by the release that went live after it.
  for (const b of branches.filter((x) => x.time > prodTime && !inProd(x.sha))) reasons.push(`${b.name} (${b.sha.slice(0, 12)}) is cut and not live: delete the branch if it is given up`);
  return reasons;
}

/** The closed record that already held exactly these fixes, or null: a release given up is not started again. */
export function givenUp(closed, fixes) {
  const same = (body) => /^fixes: (.*)$/m.exec(body ?? '')?.[1].trim() === fixes.join(', ');
  return closed.find((i) => same(i.body))?.number ?? null;
}

const newestBrief = ({ version, started, runs: briefs }) => {
  const since = Date.parse(started) - 60_000;
  return briefs.filter((r) => r.display_title === `Release brief ${version}` && Date.parse(r.created_at) >= since).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
};

/** The stage 1 run that was built and did not succeed, or null. Nothing restarts it, so somebody must be told. */
export function checksFailed(at) {
  const newest = newestBrief(at);
  return newest?.status === 'completed' && newest.artifacts && newest.conclusion !== 'success' ? newest : null;
}

// A dispatched brief that could not be built leaves no artifact (main moved before it started, or it died).
export function checksLost({ version, started, runs: briefs, now }) {
  const newest = newestBrief({ version, started, runs: briefs });
  if (!newest) return now - Date.parse(started) > 30 * 60_000;
  return newest.status === 'completed' && !newest.artifacts;
}

/** The branch the checks can run from: it must be at exactly the version, or they would check other code. */
export function checkRef({ version, main, branches }) {
  if (version === main) return 'main';
  return branches.find((b) => b.sha === version)?.name ?? null;
}

export function decide({ record, reasons, picked, ref, gaveUp = null }) {
  if (record) {
    const inside = new Set(record.fixes);
    const waiting = [...picked.fixes, ...picked.waiting].filter((id) => !inside.has(id));
    const why = picked.stopped ? picked.blocked : `release #${record.number} is not live yet`;
    return { action: 'wait', why, waiting, dispatch: !picked.stopped && !record.started && Boolean(ref) };
  }
  if (!picked.version) return { action: 'none', why: picked.blocked ?? 'no finished fix waits for a release', waiting: picked.waiting };
  const all = [...picked.fixes, ...picked.waiting];
  if (gaveUp) return { action: 'wait', why: `these fixes were given up in #${gaveUp}: take the ${RECORD_LABEL} label off it to prepare them again`, waiting: all };
  if (reasons.length) return { action: 'wait', why: reasons.join('; '), waiting: all };
  return { action: 'start', why: `${picked.fixes.length} fix(es) wait`, ...picked };
}

const list = (ids) => (ids.length ? ids.join(', ') : 'none');

export function recordBody({ version, fixes, waiting, reader, started }) {
  return [
    `version: ${version}`,
    `fixes: ${fixes.join(', ')}`,
    `checks: ${started ?? 'not started'}`,
    '',
    reader ? 'A document reader release: these changes go alone.' : `${fixes.length} fix(es) in this release.`,
    `Waiting for the next release: ${list(waiting)}`,
    `Release row text: version ${version.slice(0, 12)}, ${fixes.length} fix(es): ${fixes.join(', ')}; ${started ? `stage 1 started ${started}` : 'stage 1 not started'}; not live.`,
    '',
    started
      ? 'Stage 1 runs in release-brief.yml. The release thread finishes it, takes the test site and goes live only on the release review go.'
      : `Checks not started: no branch is at this version. Cut one (git push origin ${version}:refs/heads/release/prod-<date>) and they start on the next run.`,
    'This issue closes by itself when the version is live. Close it by hand to give the version up.',
  ].join('\n');
}

export function readRecord(issue) {
  const field = (name) => new RegExp(`^${name}:[ \\t]*(.+)$`, 'm').exec(issue.body ?? '')?.[1].trim() ?? null;
  const version = field('version');
  if (!/^[0-9a-f]{40}$/.test(version ?? '')) throw new Error(`issue #${issue.number} is labelled ${RECORD_LABEL} and names no version: fix or close it`);
  const started = field('checks');
  const reader = /^A document reader release/m.test(issue.body);
  return { number: issue.number, version, fixes: (field('fixes') ?? '').split(', ').filter(Boolean), reader, started: started === 'not started' ? null : started };
}

const dispatchChecks = (api, candidate, ref) =>
  api('actions/workflows/release-brief.yml/dispatches', { method: 'POST', body: { ref, inputs: { candidate, ref, stage: '1' } } });

/** One open issue per fault: the only way a stopped release is told to a person. */
export async function alert(title, body, { api, say }) {
  const open = await api(`issues?state=open&labels=${ALERT_LABEL}&per_page=30`);
  const had = open.find((i) => i.title === title);
  if (had) return say(`already told: issue #${had.number}`);
  const made = await api('issues', { method: 'POST', body: { title, body, labels: [ALERT_LABEL] } });
  return say(`told: issue #${made.number}`);
}

/** The record is written first: a start that dies half way leaves it, so a second release is never started. */
export async function start(picked, { api, ref, now, say }) {
  const title = `release being prepared: ${picked.version.slice(0, 12)}`;
  const made = await api('issues', { method: 'POST', body: { title, body: recordBody({ ...picked, started: null }), labels: [RECORD_LABEL] } });
  say(`release prepared: issue #${made.number}`);
  if (!ref) return say(`checks not started: cut release/prod-<date> at ${picked.version}`);
  await dispatchChecks(api, picked.version, ref);
  await api(`issues/${made.number}`, { method: 'PATCH', body: { body: recordBody({ ...picked, started: new Date(now).toISOString() }) } });
  return say(`stage 1 started on ${ref}`);
}

// ---- collectors ----

const say = (line) => {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
};

async function pullsSince(api, prodSha, head) {
  const page = (n) => api(`pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${n}`);
  const closed = await closedPullsSince(page, releaseSinceIso(prodSha, head));
  const pulls = pullsInRelease(closed, releaseShas(prodSha, head));
  const have = new Set(pulls.map((p) => p.number));
  for (const n of pulls.flatMap((p) => groupMembers(p.body))) {
    if (have.has(n)) continue;
    have.add(n);
    pulls.push(closed.find((p) => p.number === n) ?? (await api(`pulls/${n}`)));
  }
  return pulls;
}

async function main(argv) {
  const dry = argv.includes('--dry-run');
  const api = github;
  const prod = await servedVersion([`https://ipodhan.com/api/version?cb=${Date.now()}`]);
  if (!prod) throw new Error('the live version could not be read: nothing is prepared');
  git(undefined, ['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main', '+refs/heads/release/*:refs/remotes/origin/release/*']);
  const prodSha = git(undefined, ['rev-parse', `${prod.sha}^{commit}`]);
  const main = git(undefined, ['rev-parse', 'origin/main']);
  const branches = lines(git(undefined, ['for-each-ref', '--format=%(refname:lstrip=3) %(objectname) %(committerdate:unix)', 'refs/remotes/origin/release']))
    .map((l) => l.split(' '))
    .map(([name, sha, at]) => ({ name, sha, time: Number(at) * 1000 }))
    .filter((b) => RELEASE_BRANCH.test(b.name));

  const open = await api(`issues?state=open&labels=${RECORD_LABEL}&per_page=10`);
  const record = open.length ? readRecord(open[0]) : null;
  const live = record ? (await contains(prod.sha, record.version)) === true : false;
  let picked = pickVersion({ prodSha, head: main, pulls: await pullsSince(api, prodSha, main) });
  // A release that went live is closed and the next one looked at in the same run: closing an issue with the
  // workflow's own token starts nothing, and the next fixes must not wait for another merge.
  const over = Boolean(record) && live;
  const current = over ? null : record;
  const version = current?.version ?? picked.version;
  const ciRun = version ? newestRun((await api(`actions/workflows/ci.yml/runs?head_sha=${version}&per_page=30`)).workflow_runs) : null;
  const jobs = ciRun?.status === 'completed' ? (await api(`actions/runs/${ciRun.id}/jobs?per_page=50`)).jobs : [];
  const ci = ciOnVersion({ run: ciRun, jobs, version });
  const reasons = inHand({
    now: Date.now(),
    holds: await api(`issues?state=open&labels=${HOLD_LABEL}&per_page=30`),
    proofRuns: (await Promise.all(CHECK_WORKFLOWS.map(runs))).flat(),
    branches,
    prodTime: Number(git(undefined, ['show', '-s', '--format=%ct', prodSha])) * 1000,
    inProd: (sha) => isAncestor(sha, prodSha),
  });
  if (ci?.state === 'unfinished') reasons.push(`CI is still running on the version: ${ci.url}`);
  if (ci?.state === 'red') picked = { ...picked, version: null, fixes: [], waiting: [...picked.fixes, ...picked.waiting], blocked: `STOP: CI failed on ${version.slice(0, 12)} with ${list(picked.fixes)}: ${ci.url}`, stopped: true };

  const ref = checkRef({ version, main, branches });
  const closed = await api(`issues?state=closed&labels=${RECORD_LABEL}&sort=updated&per_page=20`);
  const got = decide({ record: current, reasons, picked, ref, gaveUp: current || !picked.version ? null : givenUp(closed, picked.fixes) });
  let failed = null;
  if (current?.started) {
    const briefs = (await runs('release-brief.yml')).filter((r) => r.display_title === `Release brief ${current.version}`);
    for (const r of briefs) r.artifacts = r.status === 'completed' ? (await api(`actions/runs/${r.id}/artifacts`)).total_count : 0;
    if (checksLost({ version: current.version, started: current.started, runs: briefs, now: Date.now() })) {
      current.started = null;
      got.dispatch = !picked.stopped && Boolean(ref);
      say('the checks started before were never built: they start again');
    } else failed = checksFailed({ version: current.version, started: current.started, runs: briefs });
  }

  say(`live ${prodSha.slice(0, 12)}, main ${main.slice(0, 12)}`);
  say(`${got.action.toUpperCase()}: ${got.why}`);
  say(`next version: ${picked.version ?? 'none'}${picked.reader ? ' (document reader release)' : ''}`);
  say(`its fixes (${picked.fixes.length}): ${list(picked.fixes)}`);
  say(`waiting behind it (${picked.waiting.length}): ${list(picked.waiting)}`);
  if (over) say(`release #${record.number} (${record.version.slice(0, 12)}) is live`);
  if (current) say(`being prepared: ${current.version} with ${list(current.fixes)}`);
  if (got.action === 'start') say(`checks would run from: ${ref ?? 'no branch is at this version yet'}`);
  if (failed) say(`stage 1 failed: ${failed.html_url}`);
  if (dry) return say('dry run: nothing written, nothing started');
  // A red run as well as an issue: a release that cannot go on must not look like one with nothing to do.
  if (picked.stopped || failed) process.exitCode = 1;
  if (picked.stopped) {
    const title = `release stopped: ${picked.blocked.slice(6)}`.slice(0, 250);
    await alert(title, `${picked.blocked}\n\nNo release starts by itself while this holds. Tell the coordinator: they decide what ships.\nmain: ${main}\nlive: ${prodSha}`, { api, say });
  }
  if (failed) await alert(`release #${current.number} stage 1 failed (${current.version.slice(0, 12)})`, `The checks ran and did not pass: ${failed.html_url}\nRe-run them, or close #${current.number} to give the version up.`, { api, say });

  if (over) {
    await api(`issues/${record.number}/comments`, { method: 'POST', body: { body: `${record.version.slice(0, 12)} is live` } });
    await api(`issues/${record.number}`, { method: 'PATCH', body: { state: 'closed' } });
  }
  if (got.action === 'start') return start(got, { api, ref, now: Date.now(), say });
  if (got.action === 'wait' && current) {
    if (got.dispatch) await dispatchChecks(api, current.version, ref);
    const started = got.dispatch ? new Date().toISOString() : current.started;
    const body = recordBody({ version: current.version, fixes: current.fixes, waiting: got.waiting, reader: current.reader, started });
    if (body !== open[0].body) await api(`issues/${current.number}`, { method: 'PATCH', body: { body } });
  }
  return undefined;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`no release prepared: ${err.message.split('\n')[0]} ${err.cause?.code ?? err.cause?.message ?? ''}`);
    process.exit(2);
  });
}
