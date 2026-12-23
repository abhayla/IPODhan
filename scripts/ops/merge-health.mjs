#!/usr/bin/env node
// Daily merge-queue health for the 07:30 check, beside decision-coverage.mjs (row E-ci-runner-queue). Read-only.
// Usage (in a full clone): node scripts/ops/merge-health.mjs [--hours 24] [--now ISO]
//   1. review PASS to merge: median and longest. PASS time is the PR's last "ready for review" (threads mark ready
//      right after the PASS); PRs never marked ready, or with no "Review: PASS" line, are not counted.
//   2. share of merges of main into PR branches that conflicted (replayed with git merge-tree).
//   3. share of PR Gate and Document reader job minutes spent while the PR was a draft.
// Printed as one PASS/FAIL line, with the group merge sizes and the single merges with their reasons.
// Limits: median under 45 minutes, conflicts under 10%, drafts under 20%. Exit 1 when any line is FAIL.
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { groupMembers, singleMergeReason } from '../ci/check-group-merge.mjs';

export const LIMITS = { medianMinutes: 45, conflictShare: 0.1, draftShare: 0.2 };
const REPO = 'abhayla/IPODhan';

export function median(values) {
  const s = [...values].sort((a, b) => a - b);
  if (!s.length) return null;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Draft state at `at`, from the ready_for_review / convert_to_draft events; with none, the current state. */
export function draftAt(events, at, currentDraft) {
  if (!events.length) return currentDraft;
  const sorted = [...events].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const before = sorted.filter((e) => Date.parse(e.created_at) <= Date.parse(at));
  if (before.length) return before.at(-1).event === 'convert_to_draft';
  return sorted[0].event === 'ready_for_review';
}

/** One PASS/FAIL line. A measure with nothing to measure is said so, and the line is then never a PASS. */
export function report({ waits, mergesTotal, mergesConflicted, minutesTotal, minutesDraft, groups = [], singles = [] }) {
  const pct = (n, d) => `${Math.round((100 * n) / d)}%`;
  const med = median(waits);
  const measures = [
    minutesTotal ? [minutesDraft / minutesTotal < LIMITS.draftShare,
      `test minutes on drafts ${pct(minutesDraft, minutesTotal)} (${Math.round(minutesDraft)} of ${Math.round(minutesTotal)}, limit under 20%)`] : [null, 'no test job ran'],
    mergesTotal ? [mergesConflicted / mergesTotal < LIMITS.conflictShare,
      `main-merges conflicted ${pct(mergesConflicted, mergesTotal)} (${mergesConflicted} of ${mergesTotal}, limit under 10%)`] : [null, 'no merges of main into a PR branch'],
    med === null ? [null, 'no merged PR with a review PASS and a ready time'] : [med < LIMITS.medianMinutes,
      `review PASS to main median ${Math.round(med)} min, longest ${Math.round(Math.max(...waits))} min, ${waits.length} PRs (limit: median under ${LIMITS.medianMinutes})`],
  ];
  const verdict = measures.some(([ok]) => ok === false) ? 'FAIL' : measures.some(([ok]) => ok === null) ? 'NO DATA' : 'PASS';
  const sizes = groups.length ? `group merges ${groups.length} (sizes ${groups.join(', ')})` : 'no group merge';
  const alone = singles.length ? `single merges with a reason ${singles.length}: ${singles.map((x) => `#${x.number} (${x.reason})`).join(', ')}` : 'no single merge with a reason';
  return `${verdict}: ${[...measures.map(([, text]) => text), sizes, alone].join('; ')}`;
}

const run = promisify(execFile);

/** GitHub answers the odd 502 in a few hundred calls: three tries, then fail with the real error. */
async function gh(path) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return JSON.parse((await run('gh', ['api', path], { maxBuffer: 64 * 1024 * 1024 })).stdout);
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 5000 * attempt));
    }
  }
}

/** Jobs of one run; a PR run never has more than one page. */
const jobsOf = async (r) => (await gh(`repos/${REPO}/actions/runs/${r.id}/jobs?filter=all&per_page=100`)).jobs;

/** Pages until a short page, or until `done(page)` says the rest is out of the window. */
async function pages(path, pick = (r) => r, done = () => false) {
  const out = [];
  for (let page = 1; page <= 20; page += 1) {
    const items = pick(await gh(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`));
    out.push(...items);
    if (items.length < 100 || done(items)) return out;
  }
  throw new Error(`more than 2000 results for ${path}; use a shorter --hours`);
}

async function collect(now, hours) {
  const since = now - hours * 3_600_000;
  const inWindow = (iso) => iso && Date.parse(iso) >= since && Date.parse(iso) <= now;
  const prs = await pages(`repos/${REPO}/pulls?state=all&sort=updated&direction=desc`, (r) => r, (p) => Date.parse(p.at(-1).updated_at) < since);
  const active = prs.filter((p) => Date.parse(p.updated_at) >= since);
  const events = new Map();
  for (const p of active) {
    events.set(p.number, (await pages(`repos/${REPO}/issues/${p.number}/timeline`))
      .filter((e) => e.event === 'ready_for_review' || e.event === 'convert_to_draft'));
  }

  const waits = active.filter((p) => inWindow(p.merged_at) && /^Review: PASS\b/m.test(p.body ?? '')).flatMap((p) => {
    const ready = events.get(p.number).filter((e) => e.event === 'ready_for_review').map((e) => Date.parse(e.created_at));
    return ready.length ? [(Date.parse(p.merged_at) - Math.max(...ready)) / 60_000] : [];
  });

  let mergesTotal = 0;
  let mergesConflicted = 0;
  const seen = new Set();
  for (const p of active) {
    const merges = (await pages(`repos/${REPO}/pulls/${p.number}/commits`))
      .filter((c) => c.parents.length === 2 && inWindow(c.commit.committer.date) && !seen.has(c.sha));
    if (!merges.length) continue;
    spawnSync('git', ['fetch', '-q', 'origin', `pull/${p.number}/head`]);
    for (const c of merges) {
      seen.add(c.sha);
      const r = spawnSync('git', ['merge-tree', '--write-tree', c.parents[0].sha, c.parents[1].sha]);
      if (r.status !== 0 && r.status !== 1) continue; // a parent this clone cannot get is not counted
      mergesTotal += 1;
      mergesConflicted += r.status;
    }
  }

  const byBranch = new Map(prs.map((p) => [p.head.ref, p]).reverse());
  // One query per hour: the runs list stops at 1000 results.
  const runs = [];
  for (let from = since; from < now; from += 3_600_000) {
    const slice = `${new Date(from).toISOString().slice(0, 19)}Z..${new Date(Math.min(now, from + 3_599_000)).toISOString().slice(0, 19)}Z`;
    runs.push(...await pages(`repos/${REPO}/actions/runs?event=pull_request&created=${slice}`, (r) => r.workflow_runs));
  }
  if (!runs.length) console.error('no pull_request runs in the window');

  let minutesTotal = 0;
  let minutesDraft = 0;
  const tests = runs.filter((r) => /(pr-gate|doc-reader-accuracy)\.yml$/.test(r.path) && byBranch.has(r.head_branch));
  // Eight at a time: one run at a time took over 10 minutes for a busy day.
  for (let i = 0; i < tests.length; i += 8) {
    await Promise.all(tests.slice(i, i + 8).map(async (run) => {
      const pr = byBranch.get(run.head_branch);
      const draft = draftAt(events.get(pr.number) ?? [], run.created_at, pr.draft);
      for (const job of await jobsOf(run)) {
        if (!job.runner_name || job.conclusion === 'skipped') continue;
        const minutes = Math.max(0, (Date.parse(job.completed_at ?? new Date(now).toISOString()) - Date.parse(job.started_at)) / 60_000);
        minutesTotal += minutes;
        if (draft) minutesDraft += minutes;
      }
    }));
  }
  const merged = active.filter((p) => inWindow(p.merged_at));
  const groups = merged.flatMap((p) => groupMembers(p.body)?.length || []);
  const singles = merged.flatMap((p) => {
    const reason = singleMergeReason(p.body);
    return reason ? [{ number: p.number, reason }] : [];
  });
  return { waits, mergesTotal, mergesConflicted, minutesTotal, minutesDraft, groups, singles };
}

async function main() {
  const opt = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
  const now = Date.parse(opt('--now', new Date().toISOString()));
  const hours = Number(opt('--hours', '24'));
  if (!Number.isFinite(now) || !(hours > 0)) throw new Error('--now must be a date and --hours a positive number');
  const line = report(await collect(now, hours));
  console.log(`Merge health, last ${hours} h\n${line}`);
  if (line.startsWith('FAIL')) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
