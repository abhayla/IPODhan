#!/usr/bin/env node
// Group merge rule (row E-ci-runner-queue, designlog D83), a step of the required "Review lines" job. It only adds
// failures. A group PR ("Group members: #a, #b, #c") must hold every member's head and a fully green PR Gate run.
// Any other PR may merge alone only while fewer than 3 reviewed PRs wait, or with a coordinator-approved
// "Single merge:" line. The approval is a claim in the body; the check cannot see who wrote it.
// Fails closed: anything it cannot read is a FAIL. Builtins only, runs from main's copy.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { cleanBody, parseBody } from './require-review-lines.mjs';

export const GROUP_MIN = 3;
export const GROUP_MAX = 6;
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

/** Reviewed = a readable "Review: PASS|SCRIPT @ sha" line for the current head. */
export function reviewed(pr) {
  const { lines } = parseBody(pr.body);
  return [lines.review, lines['diff review']].some((l) => l && l.bad === undefined && pr.head.sha.toLowerCase().startsWith(l.sha));
}

/** Ready, reviewed PRs still waiting for a group: not already in an open group, not a group, not approved to go alone. */
export function waitingPrs(open) {
  const carried = new Set(open.flatMap((p) => groupMembers(p.body) ?? []));
  return open.filter((p) => !p.draft && reviewed(p) && !carried.has(p.number) && !groupMembers(p.body) && !singleMergeReason(p.body))
    .map((p) => p.number).sort((a, b) => a - b);
}

// docs-only PRs get no PR Gate run (its `paths` filter).
const needsPrGate = (file) => !(file.endsWith('.md') || file.startsWith('docs/')) || /^docs\/reviews\/(detection-checks|failure-classes)/.test(file);

async function checkGroup(pr, members, api) {
  if (members.length < GROUP_MIN || members.length > GROUP_MAX) {
    return `The "Group members:" line names ${members.length} PRs: a group holds ${GROUP_MIN} to ${GROUP_MAX}, so list them as "#123, #124, #125".`;
  }
  for (const n of members) {
    if (n === pr.number) return `The group lists itself (#${n}) as a member: remove it from the "Group members:" line.`;
    const member = await api.pull(n);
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
export async function judge(number, api) {
  const pr = await api.pull(number);
  if (pr.base.ref !== 'main') return null;
  if (cleanBody(pr.body).error) return 'The PR body has an unclosed comment or code fence: close it so the merge lines can be read.';
  const members = groupMembers(pr.body);
  if (members) return checkGroup(pr, members, api);
  if (singleMergeReason(pr.body)) return null;
  let waiting = waitingPrs(await api.openPrs());
  if (waiting.length >= GROUP_MIN) {
    // A conflicting PR cannot merge at all, so it is not waiting. Only the single-PR read says so; "not worked out yet" counts.
    const read = await Promise.all(waiting.map((n) => api.pull(n)));
    waiting = waiting.filter((_, i) => read[i].mergeable !== false);
  }
  if (waiting.length < GROUP_MIN) return null;
  return `${waiting.length} reviewed PRs are waiting (${waiting.map((n) => `#${n}`).join(', ')}): put this one in a group PR of ${GROUP_MIN} to ${GROUP_MAX}, or ask the coordinator and ${SINGLE_HELP}.`;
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
