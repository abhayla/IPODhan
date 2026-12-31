// A sprint release is often a branch built on the live version by `git cherry-pick -x`, so its commits are not the
// pull requests' merge commits. Each pick names its source commit: the pull request is found through it, and the
// pick is compared with what that pull request changed. Builtins and the sibling release modules only.
import { execFileSync } from 'node:child_process';

import { attributeFiles, isAncestor } from './release-overlap.mjs';
import { groupMembers, latest, numbersIn } from './release-reviews.mjs';

const run = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Only the message's last line counts: a squash body can quote the picks its own branch was built from. */
export function pickedFrom(message) {
  return /^\(cherry picked from commit ([0-9a-f]{40})\)$/.exec(message.trimEnd().split('\n').at(-1) ?? '')?.[1] ?? null;
}

const messageOf = (sha, cwd) => run(cwd, ['log', '-1', '--format=%B', sha]);

/** The units of a release that are picks. A pull request's own merge commit is never one, whatever it quotes. */
export function findPicks(units, pulls, cwd = process.cwd()) {
  const merged = new Set(pulls.filter((p) => p.merged_at).map((p) => p.merge_commit_sha));
  return units
    .filter((u) => !merged.has(u.sha))
    .map((u) => ({ sha: u.sha, subject: u.subject, from: pickedFrom(messageOf(u.sha, cwd)) }))
    .filter((p) => p.from);
}

/**
 * Credits each pick to the pull request that merged its source. A pick with none keeps pr = null, whatever its
 * subject says. `pullsOfCommit` covers a source merged before the closed list starts; `pullOf` reads group members.
 */
export async function resolvePicks(units, picks, { pulls, closed, pullsOfCommit, pullOf }) {
  const all = [...pulls];
  const have = new Set(all.map((p) => p.number));
  const add = (p) => {
    if (!have.has(p.number)) {
      have.add(p.number);
      all.push(p);
    }
  };
  const merged = (list, sha) => list.find((p) => p.merged_at && p.merge_commit_sha === sha);
  const resolved = [];
  for (const pick of picks) {
    const pull = merged(closed, pick.from) ?? merged(await pullsOfCommit(pick.from), pick.from) ?? null;
    if (pull) {
      add(pull);
      for (const n of groupMembers(pull.body)) {
        const member = closed.find((p) => p.number === n) ?? (pullOf ? await pullOf(n) : null);
        if (member) add(member);
      }
    }
    resolved.push({ ...pick, pr: pull?.number ?? null, pull });
  }
  const bySha = new Map(resolved.map((p) => [p.sha, p.pr]));
  // Any other commit is a pull request's only when GitHub says that request merged it: a subject can claim any number.
  const own = (u) => (all.some((p) => p.number === u.pr && p.merged_at && p.merge_commit_sha === u.sha) ? u.pr : null);
  return { picks: resolved, pulls: all.sort((a, b) => a.number - b.number), units: units.map((u) => ({ ...u, pr: bySha.has(u.sha) ? bySha.get(u.sha) : own(u) })) };
}

// What git itself makes of applying base -> theirs onto ours: the tree, and the files it could not settle.
function autoApply(cwd, base, ours, theirs) {
  let out;
  let clean = true;
  try {
    out = run(cwd, ['merge-tree', '--write-tree', '--name-only', '--no-messages', `--merge-base=${base}`, ours, theirs]);
  } catch (err) {
    if (err.status !== 1) throw new Error(`git merge-tree failed: ${err.stderr || err.message}`);
    out = String(err.stdout).trim();
    clean = false;
  }
  const [tree, ...conflicts] = out.split('\n').filter(Boolean);
  return { tree, clean, conflicts };
}

const differing = (cwd, a, b) => run(cwd, ['diff', '--name-only', '--no-renames', a, b]).split('\n').filter(Boolean);

/**
 * {ok, files, why}: whether the pick is exactly what was reviewed. Two steps: main's merged commit is what the pull
 * request's head changes, and the pick is what that commit changes, both applied by git with no hand in between.
 * `pull` = null (no pull request) is judged on the second step only.
 */
export function judgePick(pick, pull, { cwd = process.cwd(), main = 'origin/main' } = {}) {
  const no = (why, files = []) => ({ ok: false, files, why });
  if (!isAncestor(pick.from, main, cwd)) return no(`its source ${pick.from.slice(0, 12)} is not on main`);
  const parent = `${pick.from}^1`;
  if (pull) {
    const head = pull.head.sha;
    const merged = autoApply(cwd, run(cwd, ['merge-base', parent, head]), parent, head);
    const files = [...new Set([...merged.conflicts, ...differing(cwd, merged.tree, `${pick.from}^{tree}`)])];
    if (files.length) return no(`what main merged differs from the pull request's head ${head.slice(0, 12)}`, files);
  }
  const picked = autoApply(cwd, parent, `${pick.sha}^1`, pick.from);
  const files = [...new Set([...picked.conflicts, ...differing(cwd, picked.tree, `${pick.sha}^{tree}`)])];
  if (!picked.clean) return no('it did not apply by itself and was resolved by hand', files);
  if (files.length) return no(`it differs from ${pick.from.slice(0, 12)} as git applies it`, files);
  return { ok: true, files: [], why: null };
}

/**
 * Commits that take each other out: a revert of another commit of this release whose result is exactly what
 * `git revert` makes. A revert edited by hand cancels nothing.
 */
export function cancelledByRevert(units, cwd = process.cwd()) {
  const inRelease = new Set(units.map((u) => u.sha));
  const gone = new Set();
  // Oldest first, so a revert of a revert cannot cancel a commit twice.
  for (const u of [...units].reverse()) {
    const target = /^This reverts commit ([0-9a-f]{40})/m.exec(messageOf(u.sha, cwd))?.[1];
    if (!target || !inRelease.has(target) || gone.has(target)) continue;
    const exact = autoApply(cwd, target, `${u.sha}^1`, `${target}^1`);
    if (exact.clean && !differing(cwd, exact.tree, `${u.sha}^{tree}`).length) {
      gone.add(target);
      gone.add(u.sha);
    }
  }
  return gone;
}

/**
 * The pull request numbers whose every commit was cancelled. A group merge is one commit on main's line, so its members
 * are found through it: a revert of the group takes them out too.
 */
export function takenOutPulls(units, cancelled, pulls, cwd = process.cwd()) {
  const numbers = (list) => [...list, ...attributeFiles(list, pulls, cwd)].map((e) => e.pr).filter((n) => n !== null);
  const out = new Set(numbers(units.filter((u) => cancelled.has(u.sha))));
  for (const n of numbers(units.filter((u) => !cancelled.has(u.sha)))) out.delete(n);
  return out;
}

/** The record that says someone read a pick that is not the reviewed change: on this candidate, naming the PR. */
export function pickReviewRecord(records, { pr, shas }) {
  const on = (r) => typeof r.sha === 'string' && r.sha.length >= 9 && shas.some((s) => s.startsWith(r.sha)) && numbersIn(r.pr).includes(pr);
  // Code reviews and release reviews count their rounds separately, so the newest of each series must agree.
  const newest = [/^R($|\W)/, /^REL($|\W)/].map((series) => latest(records.filter((r) => series.test(r.stage ?? '') && on(r)))).filter(Boolean);
  return newest.length && newest.every((r) => /^(PASS|GO)\b/.test(String(r.verdict))) ? newest.at(-1) : null;
}
