#!/usr/bin/env node
// Requirement 14.2: when finished fixes wait and no release is being prepared, fix the version, list its fixes and
// start the checks that need no test site. It never deploys and never cuts a branch; going live stays behind the
// release review. Run by staging-auto.yml.
//   STAGING_GUARD_TOKEN=... node scripts/ci/release-next.mjs [--dry-run]
// The prepared release is one open issue labelled release-preparing. It is closed by itself once the version is
// live; a person closes it to give the version up.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { activeHold, api as github, contains, HOLD_LABEL, runs, version as servedVersion } from '../deploy/staging-due.mjs';
import { sizeOfRelease } from './release-brief.mjs';
import { closedPullsSince, isAncestor, prOfSubject, pullsInRelease, readCommits, releaseShas, releaseSinceIso } from './release-overlap.mjs';
import { cancelledByRevert, pickedFrom, takenOutPulls } from './release-picks.mjs';
import { groupMembers } from './release-reviews.mjs';

export const RECORD_LABEL = 'release-preparing';
const RELEASE_BRANCH = /^release\/prod-/;
const CHECK_WORKFLOWS = ['release-brief.yml', 'release-preflight.yml'];

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const lines = (text) => text.split('\n').filter(Boolean);

const SAYS_REVERTS = /^\s*(this )?reverts\b/im;
const PHRASE = /\brevert(s|ed)?\b|\btakes? .*\bout\b|\bleaves the release\b/i;

/**
 * The changes main has taken out and put back since `prodSha`, worked out only in the simple case: each change moves at
 * most once out and once back. {binds, stop}: a bind {on, by} means a version holding `on` must also hold `by`, both
 * commits of main's own line. `stop` names the first revert that is anything more, or that cannot be tied to exactly one
 * change; then nothing is chosen, because a guess could ship a change main took out. Every commit is read, so a revert
 * inside a group merge counts. Targets: "This reverts commit <sha>", or the shas and PR numbers on the line that says
 * what is taken out.
 */
export function takeouts({ prodSha, head, pulls, cwd = process.cwd() }) {
  const trunk = readCommits(prodSha, head, cwd).reverse();
  const full = (short) => {
    try {
      return git(cwd, ['rev-parse', '--verify', '--quiet', `${short}^{commit}`]);
    } catch {
      return undefined;
    }
  };
  // The first commit on main's line that holds a commit; null when it is live already or not on the way to `head`.
  const holding = (sha) => (isAncestor(sha, prodSha, cwd) ? null : (trunk.find((u) => isAncestor(sha, u.sha, cwd))?.sha ?? null));
  const parentsOf = (sha) => git(cwd, ['show', '-s', '--format=%P', sha]).split(' ');
  let live = null;
  // The commit a pull request number stands for; `#n` when it is live with no commit here, undefined when nobody can tell.
  const commitOfPr = (n) => {
    const own = trunk.find((u) => u.pr === n)?.sha;
    if (own) return own;
    const sha = pulls.find((p) => p.number === n)?.head?.sha;
    if (sha && full(sha)) return sha;
    live ??= new Set(lines(git(cwd, ['log', '--format=%s', prodSha])).map(prOfSubject));
    return live.has(n) ? `#${n}` : undefined;
  };
  const moves = new Map(); // revert commit -> {change, kind: 'out' | 'back'}
  const inUnit = new Map(); // main-line commit -> the moves it brought
  const changes = new Map(); // change -> {state: 'out' | 'back', by}
  const binds = [];
  const named = (ref) => {
    const pr = trunk.find((u) => u.sha === ref)?.pr;
    return pr ? `#${pr} (${ref.slice(0, 12)})` : ref.slice(0, 12);
  };

  // What a revert's target is: the change it moves and what had happened to it there. null = cannot be told.
  const read = (target) => {
    if (target.startsWith('#')) return { change: target, was: null, on: null };
    const on = holding(target);
    if (!on && !isAncestor(target, prodSha, cwd)) return null;
    const move = moves.get(target);
    if (move) return { change: move.change, was: move.kind, on };
    const brought = on && inUnit.get(on);
    // Reverting a whole group that brought a revert is a move of that change only if it brought nothing else.
    if (brought && (target === on || parentsOf(target).length > 1)) {
      const own = lines(git(cwd, ['rev-list', '--no-merges', `${on}^1..${on}`]));
      const one = new Set(brought.map((m) => `${m.change} ${m.kind}`)).size === 1;
      return one && own.every((c) => moves.has(c)) ? { change: brought[0].change, was: brought[0].kind, on } : null;
    }
    return { change: on ?? target, was: null, on };
  };

  for (const sha of lines(git(cwd, ['rev-list', '--topo-order', '--reverse', `${prodSha}..${head}`]))) {
    const by = holding(sha);
    if (!by) continue;
    const message = git(cwd, ['log', '-1', '--format=%B', sha]);
    const subject = message.split('\n')[0];
    const exact = [...message.matchAll(/^This reverts commit ([0-9a-f]{40})/gm)].map((m) => m[1]);
    const said = message.split('\n').filter((l) => PHRASE.test(l)).join('\n');
    const shas = (exact.length ? exact : (said.match(/\b[0-9a-f]{7,40}\b/g) ?? [])).map(full);
    const prs = exact.length ? [] : [...said.matchAll(/#(\d+)\b/g)].map((m) => Number(m[1])).filter((n) => n !== prOfSubject(subject));
    // A hex word in prose that is no commit is not a target; the sha git wrote itself must be one.
    const targets = [...(exact.length ? shas : shas.filter(Boolean)), ...prs.map(commitOfPr)];
    const stop = (why) => ({ binds, stop: `${why} (revert in ${named(by)})` });
    if (!targets.length) {
      if (/^revert\b/i.test(subject) || SAYS_REVERTS.test(message)) return stop('a revert does not say what it takes out');
      continue;
    }
    const got = targets.map((t) => (t === undefined ? null : read(t)));
    if (got.includes(null)) return stop('a revert names something that cannot be tied to one change');
    // Added and removed again inside one unit: nothing of it ever reached main.
    const moved = got.filter((g) => g.was || g.on !== by);
    if (!moved.length) continue;
    if (new Set(moved.map((g) => g.change)).size > 1) return stop(`one revert moves more than one change: ${moved.map((g) => named(g.change)).join(', ')}`);
    const { change, was, on } = moved[0];
    // A merge commit repeats the words of the revert it brought: that is one move, not a second one.
    if (parentsOf(sha).length > 1 && inUnit.get(by)?.some((m) => m.change === change)) continue;
    const before = changes.get(change);
    if (was === 'back' || (was === 'out' ? before?.state !== 'out' : before)) return stop(`${named(change)} is taken out or put back more than once`);
    const kind = was === 'out' ? 'back' : 'out';
    if (kind === 'out' && on) binds.push({ on, by });
    // A live change taken out and put back again: a version between the two would take it off the site.
    if (kind === 'back' && !holding(change.startsWith('#') ? prodSha : change)) binds.push({ on: before.by, by });
    changes.set(change, { state: kind, by });
    moves.set(sha, { change, kind });
    inUnit.set(by, [...(inUnit.get(by) ?? []), { change, kind }]);
  }
  return { binds, stop: null };
}

/**
 * The newest commit on main's own line that may ship next: at most 10 fixes, a document reader change alone (the
 * release brief's own size check), every live change in it, and no change main has since taken out without its
 * revert. {version, fixes, reader, waiting, blocked, stopped}. `stopped` = a person must look before any release.
 */
export function pickVersion({ prodSha, head, pulls, cwd = process.cwd() }) {
  const none = (blocked, waiting = [], stopped = false) => ({ version: null, fixes: [], reader: false, waiting, blocked, stopped });
  // A live release built by cherry-pick is not on main: the next version must hold the source of every pick.
  const sources = [];
  for (const sha of lines(git(cwd, ['rev-list', '--no-merges', `${head}..${prodSha}`]))) {
    const from = pickedFrom(git(cwd, ['log', '-1', '--format=%B', sha]));
    if (!from || !isAncestor(from, head, cwd)) return none(`live commit ${sha.slice(0, 12)} is not on main: a version from main would take it away`);
    sources.push(from);
  }

  const trunk = readCommits(prodSha, head, cwd);
  const { binds, stop } = takeouts({ prodSha, head, pulls, cwd });

  const sizeAt = (candidate) => {
    const units = readCommits(prodSha, candidate, cwd);
    const cancelled = cancelledByRevert(units, cwd);
    const kept = units.filter((u) => !cancelled.has(u.sha));
    const inRange = pullsInRelease(pulls, releaseShas(prodSha, candidate, cwd));
    const gone = takenOutPulls(units, cancelled, inRange, cwd);
    const got = sizeOfRelease({ prodSha, candidate, pulls: inRange, gone, units: kept, cwd });
    return { ...got, fixes: [...got.reader, ...got.other] };
  };

  const ordered = (ids) => [...ids].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (stop) return none(`STOP: ${stop}`, ordered(trunk.length ? sizeAt(head).fixes : []), true);

  let best = null;
  let first = null;
  // Oldest first, so the list reads in merge order.
  for (const u of [...trunk].reverse()) {
    if (!sources.every((from) => isAncestor(from, u.sha, cwd))) continue;
    const takenOutLater = binds.some((t) => !isAncestor(t.by, u.sha, cwd) && isAncestor(t.on, u.sha, cwd));
    if (takenOutLater) continue;
    const got = sizeAt(u.sha);
    if (got.fixes.length) first ??= got;
    if (got.ok && got.fixes.length) best = { version: u.sha, ...got };
  }

  const all = trunk.length ? sizeAt(head).fixes : [];
  if (!best) return all.length ? none(first ? first.lines.join('; ') : 'no commit on main holds the live changes without one main has taken out', ordered(all)) : none(null);
  const chosen = new Set(best.fixes);
  return { version: best.version, fixes: ordered(best.fixes), reader: best.reader.length > 0, waiting: ordered(all.filter((id) => !chosen.has(id))), blocked: null, stopped: false };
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
    return { action: 'wait', why: `release #${record.number} is not live yet`, waiting, dispatch: !record.started && Boolean(ref) };
  }
  if (!picked.version) return { action: 'none', why: picked.blocked ?? 'no finished fix waits for a release', waiting: picked.waiting };
  if (gaveUp) return { action: 'wait', why: `these fixes were given up in #${gaveUp}: take the ${RECORD_LABEL} label off it to prepare them again`, waiting: [...picked.fixes, ...picked.waiting] };
  if (reasons.length) return { action: 'wait', why: reasons.join('; '), waiting: [...picked.fixes, ...picked.waiting] };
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

export const ALERT_LABEL = 'release-stopped';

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
  const picked = pickVersion({ prodSha, head: main, pulls: await pullsSince(api, prodSha, main) });
  const reasons = inHand({
    now: Date.now(),
    holds: await api(`issues?state=open&labels=${HOLD_LABEL}&per_page=30`),
    proofRuns: (await Promise.all(CHECK_WORKFLOWS.map(runs))).flat(),
    branches,
    prodTime: Number(git(undefined, ['show', '-s', '--format=%ct', prodSha])) * 1000,
    inProd: (sha) => isAncestor(sha, prodSha),
  });
  // A release that went live is closed and the next one looked at in the same run: closing an issue with the
  // workflow's own token starts nothing, and the next fixes must not wait for another merge.
  const over = Boolean(record) && live;
  const current = over ? null : record;
  const ref = checkRef({ version: current?.version ?? picked.version, main, branches });
  const closed = await api(`issues?state=closed&labels=${RECORD_LABEL}&sort=updated&per_page=20`);
  const got = decide({ record: current, reasons, picked, ref, gaveUp: current || !picked.version ? null : givenUp(closed, picked.fixes) });
  let failed = null;
  if (current?.started) {
    const briefs = (await runs('release-brief.yml')).filter((r) => r.display_title === `Release brief ${current.version}`);
    for (const r of briefs) r.artifacts = r.status === 'completed' ? (await api(`actions/runs/${r.id}/artifacts`)).total_count : 0;
    if (checksLost({ version: current.version, started: current.started, runs: briefs, now: Date.now() })) {
      current.started = null;
      got.dispatch = Boolean(ref);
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
  if (picked.stopped) await alert(`release stopped: ${picked.blocked.slice(6)}`, `No release starts by itself until this is out of the range. The coordinator decides what ships; prepare that release by hand.\nmain: ${main}\nlive: ${prodSha}`, { api, say });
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
