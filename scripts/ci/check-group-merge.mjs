#!/usr/bin/env node
// Group merge rule (row E-ci-runner-queue, designlog D83), a step of the required "Review lines" job. It only adds
// failures. A group PR ("Group members: #a, #b, #c") must hold every member's head and a fully green PR Gate run.
// Any other PR may merge alone only while fewer than 3 reviewed PRs wait, or with a coordinator-approved
// "Single merge:" line. The approval is a claim in the body; the check cannot see who wrote it.
// Row E-paperwork-before-review (D150): a ready, reviewed PR untouched for 1 hour may merge alone without that line.
// A "Hold: <reason>" line (or draft state) keeps a PR held; nothing here releases it.
// Fails closed: anything it cannot read is a FAIL. Builtins only, runs from main's copy.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { cleanBody, parseBody } from './require-review-lines.mjs';

export const GROUP_MIN = 3;
export const GROUP_MAX = 6;
export const ALONE_AFTER_MS = 60 * 60 * 1000;
// Starts after the 27 Dec release, so the rule cannot move a PR queued for the 26 or 27 Dec releases.
export const ALONE_FROM = Date.parse('2026-12-28T00:00:00+05:30');
const PR_GATE = '.github/workflows/pr-gate.yml';
const SINGLE_HELP = 'add the line "Single merge: <reason>, approved by coordinator" to the PR body';

const linesStarting = (body, re) => (cleanBody(body).text ?? '').split('\n').map((l) => re.exec(l)).filter(Boolean);

/** Member PR numbers from the "Group members:" line; null when there is no such line. */
export function groupMembers(body) {
  const found = linesStarting(body, /^\s{0,3}group members\s*:\s*(.*)$/i);
  if (!found.length) return null;
  return [...new Set(found.flatMap((m) => [...m[1].matchAll(/#(\d+)/g)].map((x) => Number(x[1]))))];
}

/** The reason on an approved "Single merge:" line, or null. */
export function singleMergeReason(body) {
  return linesStarting(body, /^\s{0,3}single merge\s*:\s*(\S.*?)\s*,\s*approved by coordinator\.?\s*$/i)[0]?.[1] ?? null;
}

// Also as a heading, list item, quote or bold; a hold with no reason still holds (fails closed).
const HOLD_LINE = /^\s{0,3}(?:(?:#{1,6}|[-*+>])\s+)?(?:\*\*|__)?hold\s*(?:\*\*|__)?\s*:(?:\*\*|__)?(.*)$/i;

/** The reason on a "Hold:" line, or null when the PR is not held. */
export function holdReason(body) {
  const found = linesStarting(body, HOLD_LINE)[0];
  return found ? found[1].trim() || 'no reason given' : null;
}

/**
 * When this PR may merge alone. `updated_at` moves on every change to the PR (body line, ready, push, comment) and not
 * when main moves, so one hour after it is never earlier than one hour after the PASS. null = never by time.
 */
export function aloneAt(pr) {
  const touched = Date.parse(pr.updated_at);
  if (pr.draft || !reviewed(pr) || holdReason(pr.body) || Number.isNaN(touched)) return null;
  return Math.max(touched + ALONE_AFTER_MS, ALONE_FROM);
}

/** Reviewed = a readable "Review: PASS|SCRIPT @ sha" line for the current head. */
export function reviewed(pr) {
  const { lines } = parseBody(pr.body);
  return [lines.review, lines['diff review']].some((l) => l && l.bad === undefined && pr.head.sha.toLowerCase().startsWith(l.sha));
}

const validSize = (members) => members !== null && members.length >= GROUP_MIN && members.length <= GROUP_MAX;

// Only a group that can actually merge takes its members out of the count.
const carries = (p) => !p.draft && reviewed(p) && validSize(groupMembers(p.body));

/** Ready, reviewed PRs still waiting for a group: not carried by one, not a group, not approved to go alone. */
export function waitingPrs(open) {
  const carried = new Set(open.filter(carries).flatMap((p) => groupMembers(p.body)));
  return open.filter((p) => !p.draft && reviewed(p) && !carried.has(p.number) && !validSize(groupMembers(p.body)) && !singleMergeReason(p.body) && !holdReason(p.body))
    .map((p) => p.number).sort((a, b) => a - b);
}

const ist = (ms) => `${new Date(ms + 330 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ')} IST`;

// GitHub works `mergeable` out after the first read, so null is read again; still unknown counts as waiting.
async function canMerge(n, api) {
  for (let attempt = 1; ; attempt += 1) {
    const { mergeable } = await api.pull(n);
    if ((mergeable !== null && mergeable !== undefined) || attempt === 3) return mergeable !== false;
    await api.pause();
  }
}

// docs-only PRs get no PR Gate run (its `paths` filter).
const needsPrGate = (file) => !(file.endsWith('.md') || file.startsWith('docs/')) || /^docs\/reviews\/(detection-checks|failure-classes)/.test(file);

async function checkGroup(pr, members, api) {
  if (pr.auto_merge && pr.auto_merge.merge_method !== 'merge') {
    return 'A group PR goes into main as a merge commit, so that its members close: turn auto-merge off and turn it on again with the merge method "merge".';
  }
  if (!validSize(members)) {
    return `The "Group members:" line names ${members.length} PRs: a group holds ${GROUP_MIN} to ${GROUP_MAX}, so list them as "#123, #124, #125".`;
  }
  for (const n of members) {
    if (n === pr.number) return `The group lists itself (#${n}) as a member: remove it from the "Group members:" line.`;
    const member = await api.pull(n);
    if (holdReason(member.body)) return `Group member #${n} is held ("Hold:" line): take it out of the group.`;
    if (member.state !== 'open') return `Group member #${n} is not open: remove it from the "Group members:" line.`;
    const status = await api.compare(member.head.sha, pr.head.sha);
    if (status !== 'ahead' && status !== 'identical') {
      return `The latest commit of member #${n} is not in this group: merge that branch into the group branch.`;
    }
  }
  if ((await api.files(pr.number)).some(needsPrGate)) {
    const run = (await api.runs(pr.head.sha)).filter((r) => r.path === PR_GATE && r.conclusion !== 'cancelled')
      .sort((a, b) => b.id - a.id)[0];
    const jobs = run?.status === 'completed' ? await api.jobs(run.id) : [];
    const notPassed = jobs.filter((j) => j.conclusion !== 'success').map((j) => j.name);
    if (!jobs.length || notPassed.length) {
      return `The group's PR Gate tests have not all passed on this commit (${notPassed.join(', ') || 'no finished run'}): run PR Gate and wait for every job to pass.`;
    }
  }
  return null;
}

/** null = may merge; otherwise one sentence saying what to do. Throws when GitHub cannot be read. */
export async function judge(number, api, now = Date.now()) {
  const pr = await api.pull(number);
  if (pr.base.ref !== 'main') return null;
  if (cleanBody(pr.body).error) return 'The PR body has an unclosed comment or code fence: close it so the merge lines can be read.';
  const held = holdReason(pr.body);
  if (held) return `PR #${number} is held ("Hold: ${held}"): remove that line when the hold is lifted.`;
  const members = groupMembers(pr.body);
  if (members) return checkGroup(pr, members, api);
  if (singleMergeReason(pr.body)) return null;
  const open = await api.openPrs();
  const group = open.find((p) => p.number !== number && groupMembers(p.body)?.includes(number));
  if (group) return `PR #${number} is listed in group PR #${group.number}: let it merge through that group, or take it off that list, or ask the coordinator and ${SINGLE_HELP}.`;
  let waiting = waitingPrs(open);
  if (waiting.length >= GROUP_MIN) {
    // A conflicting PR cannot merge at all, so it is not waiting.
    const mergeable = await Promise.all(waiting.map((n) => canMerge(n, api)));
    waiting = waiting.filter((_, i) => mergeable[i]);
  }
  if (waiting.length < GROUP_MIN) return null;
  const at = aloneAt(pr);
  if (at !== null && now >= at) return null;
  const later = at === null ? '' : ` Or re-run this job after ${ist(at)}, when it may merge alone.`;
  return `${waiting.length} reviewed PRs are waiting (${waiting.map((n) => `#${n}`).join(', ')}): put this one in a group PR of ${GROUP_MIN} to ${GROUP_MAX}, or ask the coordinator and ${SINGLE_HELP}.${later}`;
}

const execFileAsync = promisify(execFile);

export function githubApi(repo) {
  const get = async (path) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return JSON.parse((await execFileAsync('gh', ['api', `repos/${repo}/${path}`], { maxBuffer: 64 * 1024 * 1024 })).stdout);
      } catch (e) {
        if (attempt === 3) throw new Error(String(e.stderr ?? e.message).split('\n')[0]);
        await new Promise((r) => setTimeout(r, 3000 * attempt));
      }
    }
  };
  // A list that does not end is not a list that was read.
  const all = async (path) => {
    const out = [];
    for (let page = 1; page <= 30; page += 1) {
      const items = await get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      out.push(...items);
      if (items.length < 100) return out;
    }
    throw new Error(`more than 3000 results for ${path}`);
  };
  return {
    pull: (n) => get(`pulls/${n}`),
    openPrs: () => all('pulls?state=open&base=main'),
    compare: async (base, head) => (await get(`compare/${base}...${head}?per_page=1`)).status,
    files: async (n) => (await all(`pulls/${n}/files`)).map((f) => f.filename),
    runs: async (sha) => (await get(`actions/runs?head_sha=${sha}&event=pull_request&per_page=100`)).workflow_runs,
    jobs: async (id) => (await get(`actions/runs/${id}/jobs?per_page=100`)).jobs,
    pause: () => new Promise((r) => setTimeout(r, 5000)),
  };
}

async function main() {
  const { REPO, PR_NUMBER } = process.env;
  if (!REPO || !/^\d+$/.test(PR_NUMBER ?? '')) throw new Error('REPO and PR_NUMBER are required');
  const problem = await judge(Number(PR_NUMBER), githubApi(REPO));
  if (problem) { console.log(`::error::${problem}`); process.exit(1); }
  console.log('PASS: group merge rule');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => {
    console.log(`::error::GitHub could not be read, so the group merge rule cannot be checked: re-run this job. (${String(e.message).replace(/[\r\n]/g, ' ')})`);
    process.exit(1);
  });
}
