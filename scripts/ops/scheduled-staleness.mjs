#!/usr/bin/env node
// scripts/ops/scheduled-staleness.mjs - detection check `scheduled_workflow_stale` (row E-nightly-staleness).
// WHY: GitHub starts scheduled workflows late or not at all (15 Dec 2026: floor-reading's 05:00 IST cron fired 17 h
// late, bse-reference-read 19 h late). A late or missing nightly run raised no signal, so a nightly check could be a
// day old with nothing red (.claude/rules/signal-ownership.md R3). This is the consumer: it fails when a watched
// workflow has no COMPLETED run (success or failure; a failure is the workflow's own verdict, e.g. floor-delta exit 3, and shows the reading ran) on main inside its allowed age. Cancelled, skipped and unfinished runs never count.
// Usage: GITHUB_TOKEN=... node scripts/ops/scheduled-staleness.mjs [--repo owner/name] [--now ISO]
// Exit: 0 all fresh, 1 at least one STALE or UNKNOWN, 2 usage error. Every line names the workflow (R1).

// Watched nightly workflows (their cron lives in the workflow file). maxAgeHours: 26 for a nightly job.
export const WATCHED = [
  { file: 'floor-reading.yml', maxAgeHours: 26 },
  { file: 'hand-repair-count.yml', maxAgeHours: 26 },
  { file: 'document-gaps-reading.yml', maxAgeHours: 26 },
  { file: 'daily-gap-check.yml', maxAgeHours: 26 },
  { file: 'bse-reference-read.yml', maxAgeHours: 26 },
  { file: 'reference-diff-guard.yml', maxAgeHours: 26 },
  { file: 'page-completeness.yml', maxAgeHours: 26 },
  { file: 'sync-rank-rules-from-prod.yml', maxAgeHours: 26 },
  { file: 'mutation-guard-sweep.yml', maxAgeHours: 192 }, // weekly (Sunday 08:30 IST): 8 days
  { file: 'review-sweep.yml', maxAgeHours: 26 },
  { file: 'staging-auto.yml', maxAgeHours: 26 },
  // Releases start test.yml by hand every day, so only a scheduled run shows the night check ran.
  { file: 'test.yml', maxAgeHours: 26, event: 'schedule' },
];
// Every workflow with a `schedule:` block on main is listed above; prod-verify.yml carries none (its cron lives on
// the VPS). A new scheduled workflow is added here in the PR that adds its cron.
export const BRANCH = 'main';

/**
 * Pure decision. runs: workflow runs newest first, each { conclusion, created_at, event }.
 * Returns { status: 'FRESH'|'STALE'|'UNKNOWN', ageHours, lastCompleted, event }.
 * runs === null means the run list could not be read: UNKNOWN, never FRESH (a failed read concludes nothing).
 */
export function judgeWorkflow(runs, now, maxAgeHours, cause = null) {
  if (!Array.isArray(runs)) return { status: 'UNKNOWN', ageHours: null, lastCompleted: null, event: null, cause };
  const newest = runs.filter((r) => r && (r.head_branch === undefined || r.head_branch === BRANCH) && Number.isFinite(Date.parse(r.created_at)))
    .reduce((a, b) => (a && Date.parse(a.created_at) >= Date.parse(b.created_at) ? a : b), null);
  const newestAny = newest ? { at: newest.created_at, event: newest.event ?? null, conclusion: newest.conclusion ?? newest.status ?? null, id: newest.id ?? null } : null;
  const ok = runs.filter((r) => r && (r.conclusion === 'success' || r.conclusion === 'failure') && (r.head_branch === undefined || r.head_branch === BRANCH) && Number.isFinite(Date.parse(r.created_at)));
  if (ok.length === 0) return { status: 'STALE', ageHours: null, lastCompleted: null, event: null, newestAny };
  const latest = ok.reduce((a, b) => (Date.parse(b.created_at) > Date.parse(a.created_at) ? b : a));
  const ageHours = (now.getTime() - Date.parse(latest.created_at)) / 3_600_000;
  return { status: ageHours > maxAgeHours ? 'STALE' : 'FRESH', ageHours, lastCompleted: latest.created_at, event: latest.event ?? null, conclusion: latest.conclusion, newestAny };
}

const ist = (iso) => `${new Date(Date.parse(iso) + 19_800_000).toISOString().slice(0, 16).replace('T', ' ')} IST`;

export function formatLine(file, maxAgeHours, j) {
  if (j.status === 'UNKNOWN') return `UNKNOWN ${file}: the run list could not be read (${j.cause ?? 'no cause given'}); nothing concluded`;
  const n = j.newestAny ? `; newest run of any outcome: ${j.newestAny.at} = ${ist(j.newestAny.at)} ${j.newestAny.event} ${j.newestAny.conclusion} id ${j.newestAny.id}` : '; no run on record';
  if (j.lastCompleted === null) return `STALE ${file}: no completed run on record on main (limit ${maxAgeHours} h)${n}`;
  return `${j.status} ${file}: last completed run ${j.lastCompleted} = ${ist(j.lastCompleted)} (${j.event}, ${j.conclusion ?? 'success'}), ${j.ageHours.toFixed(1)} h old, limit ${maxAgeHours} h${j.status === 'STALE' ? n : ''}`;
}

export async function checkAll({ fetchRuns, now = new Date(), watched = WATCHED }) {
  const lines = [];
  let bad = 0;
  for (const w of watched) {
    let runs = null;
    let cause = null;
    try { runs = await fetchRuns(w.file); } catch (e) { cause = `${e?.message ?? e}${e?.cause?.code ? ` ${e.cause.code}` : ''}`; }
    if (w.event && Array.isArray(runs)) runs = runs.filter((r) => r.event === w.event);
    const j = judgeWorkflow(runs, now, w.maxAgeHours, cause);
    if (j.status !== 'FRESH') bad++;
    lines.push(formatLine(w.file, w.maxAgeHours, j));
  }
  return { lines, bad };
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const repo = arg('--repo') ?? process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !token) { console.error('usage: GITHUB_TOKEN=... scheduled-staleness.mjs --repo owner/name'); process.exit(2); }
  const now = arg('--now') ? new Date(arg('--now')) : new Date();
  if (!Number.isFinite(now.getTime())) { console.error('--now must be an ISO instant'); process.exit(2); }
  const fetchRuns = async (file) => {
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${file}/runs?branch=${BRANCH}&per_page=50`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()).workflow_runs ?? [];
  };
  const { lines, bad } = await checkAll({ fetchRuns, now });
  for (const l of lines) console.log(l);
  console.log(bad === 0 ? 'SCHEDULED_STALENESS ok' : `SCHEDULED_STALENESS ${bad} workflow(s) not fresh`);
  process.exit(bad === 0 ? 0 : 1);
}

import { fileURLToPath } from 'node:url';
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
