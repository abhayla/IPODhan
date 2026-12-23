#!/usr/bin/env node
// Lists what has silently fallen behind: decisions nothing names, plans still waiting after approval, rows behind
// their merged PR, merged PRs no row names, new rows without module or issue_type (E-proc-coverage-check, D77).
// Read-only: it prints, and never edits the tracker.
//
// Usage: node scripts/ops/decision-coverage.mjs --decisions <designlog export> --rows <issues export> --plans <fixplan export>
//        [--prs <file>] [--checklists <config json>] [--now ISO] [--days 14] [--since-hours 48]
// Exports: db_list with as_file true. Without --prs the last 500 PRs are read with `gh api` (needs repo access).
// A decision is covered when a row, plan or PR names its id (D64), or its designlog document has `covered_by`
// (a row id, plan id or PR number, or "none: <why no work is needed>").
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readExport, isDone, hoursSince } from './lib/tracker-rows.mjs';
import { checkPlanLines, waitingRows, needsAbhay, closedWithoutProof } from './lib/plan-lines.mjs';

const MAX_LINES = 20;
const MAX_IDS = 40;
const DEFAULT_CHECKLISTS = fileURLToPath(new URL('./plan-checklists.json', import.meta.url));
const REPO = 'abhayla/IPODhan';

const names = (text, id) => new RegExp(`\\b${id}\\b`).test(text);
const decidedAt = (d) => Date.parse(d.ts ?? String(d.date_ist ?? '').slice(0, 10));
const prNumbers = (r) => (String(r.pr ?? '').match(/\d{3,5}/g) ?? []).map(Number);
const short = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 90);

export function checkCoverage({ decisions, rows, plans, prs }, { now = new Date(), days = 14, sinceHours = 48 } = {}) {
  const recent = (iso, hours) => { const h = hoursSince(iso, now); return h !== null && h <= hours; };
  const rowTexts = rows.map((r) => ({ id: r.id, text: JSON.stringify(r) }));
  const otherText = [...plans.map((p) => JSON.stringify(p)), ...prs.map((p) => `${p.title ?? ''}\n${p.body ?? ''}`)].join('\n');

  const uncovered = decisions.filter((d) => {
    if (!/^decided/i.test(String(d.status ?? '')) || String(d.covered_by ?? '').trim()) return false;
    if (!(now.getTime() - decidedAt(d) <= days * 86_400_000)) return false;
    // Early tracker rows are also called D1..D8; a row's own id is not a mention of the decision.
    return !names(otherText, d.id) && !rowTexts.some((r) => r.id !== d.id && names(r.text, d.id));
  });

  const stalePlans = plans.flatMap((p) => {
    const state = [p.status, p.forecast].map((v) => String(v ?? '')).find((v) => /proposed|waiting/i.test(v));
    if (!state) return [];
    const since = Date.parse(String(p.updated ?? p.written ?? '').replace(/\s*(,.*|IST.*)$/, '')) || 0;
    const later = decisions.filter((d) => /^decided/i.test(String(d.status ?? '')) && /approv/i.test(String(d.decision ?? ''))
      && (p.id === 'overview' || d.module === p.id) && decidedAt(d) > since);
    return later.length ? [{ id: p.id, state, by: later.map((d) => d.id) }] : [];
  });

  const merged = new Set(prs.filter((p) => p.merged_at).map((p) => p.number));
  const staleRows = rows.filter((r) => {
    const nums = prNumbers(r);
    return /^(in progress|not started)\b|, not started\b/i.test(String(r.status ?? '')) && nums.length > 0 && nums.every((n) => merged.has(n));
  });

  const named = new Set(rows.flatMap(prNumbers));
  const unnamedPrs = prs.filter((p) => p.merged_at && recent(p.merged_at, sinceHours) && !named.has(p.number));

  const untagged = rows.filter((r) => (!r.module || !r.issue_type) && !isDone(r) && recent(r.created ?? r.updated_ts, sinceHours));

  return { uncovered, stalePlans, staleRows, unnamedPrs, untagged };
}

const idLine = (label, ids) => (ids.length
  ? [`${label} (${ids.length}): ${ids.slice(0, MAX_IDS).join(', ')}${ids.length > MAX_IDS ? `, +${ids.length - MAX_IDS} more` : ''}`]
  : []);

// The three plan-line reports: counts first, then ids. An unreadable input is always printed.
export function formatPlanReport({ plan, waiting, abhay, unproved }) {
  return [
    `PLAN CHECK: lines with no task ${plan.missing.length}, rows waiting on a merged PR ${waiting.length}, `
      + `waiting on Abhay over 2 days ${abhay.length}, decisions closed without proof ${unproved.length}, unreadable ${plan.unreadable.length}`,
    ...plan.unreadable.map((u) => `UNREADABLE, not checked: ${u}`),
    ...idLine('NO TASK', plan.missing),
    ...idLine('WAITS ON A MERGED PR', waiting.map((r) => r.id)),
    ...idLine('NEEDS ABHAY', abhay.map((r) => r.id)),
    ...idLine('NO PROOF', unproved),
    ...idLine('PLAN CHANGED, update its checklist', plan.changed),
    ...idLine('PLAN WITH NO CHECKLIST', plan.unlisted),
  ].join('\n');
}

export function formatReport({ uncovered, stalePlans, staleRows, unnamedPrs, untagged }) {
  const head = `COVERAGE: decisions not covered ${uncovered.length}, rows behind their PR ${staleRows.length}, `
    + `plans still waiting ${stalePlans.length}, merged PRs on no row ${unnamedPrs.length}, rows untagged ${untagged.length}`;
  const lines = [
    ...uncovered.map((d) => `DECISION ${d.id} (${d.module ?? 'no module'}): no row, plan or PR names it: ${short(d.decision)}`),
    ...staleRows.map((r) => `ROW ${r.id}: says "${short(r.status)}" but PR ${prNumbers(r).join(', ')} merged`),
    ...stalePlans.map((p) => `PLAN ${p.id}: says "${short(p.state)}" but approved later (${p.by.join(', ')})`),
    ...unnamedPrs.map((p) => `PR ${p.number} merged, on no row: ${short(p.title)}`),
    ...untagged.map((r) => `ROW ${r.id}: no ${[!r.module && 'module', !r.issue_type && 'issue_type'].filter(Boolean).join(' or ')}`),
  ];
  const shown = lines.slice(0, MAX_LINES);
  if (lines.length > MAX_LINES) shown.push(`(${lines.length - MAX_LINES} more not shown)`);
  return [head, ...shown].join('\n');
}

function fetchPrs() {
  const out = [];
  for (let page = 1; page <= 5; page += 1) {
    const batch = JSON.parse(execFileSync('gh', ['api', `repos/${REPO}/pulls?state=all&sort=updated&direction=desc&per_page=100&page=${page}`],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
    out.push(...batch.map(({ number, title, body, merged_at }) => ({ number, title, body, merged_at })));
    if (batch.length < 100) break;
  }
  return out;
}

function main(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i += 2) opt[argv[i].replace(/^--/, '')] = argv[i + 1];
  const now = opt.now ? new Date(opt.now) : new Date();
  if (!opt.decisions || !opt.rows || !opt.plans || Number.isNaN(now.getTime())) {
    console.error('usage: decision-coverage.mjs --decisions <file> --rows <file> --plans <file> [--prs <file>] [--now ISO] [--days N] [--since-hours H]');
    return 2;
  }
  const input = {
    decisions: readExport(opt.decisions),
    rows: readExport(opt.rows),
    plans: readExport(opt.plans),
    prs: opt.prs ? JSON.parse(readFileSync(opt.prs, 'utf8')) : fetchPrs(),
  };
  // An empty export means the read failed; "0 findings" would hide it.
  if (!input.decisions.length || !input.rows.length || !input.plans.length) {
    console.error('empty tracker export: nothing was checked');
    return 1;
  }
  console.log(formatReport(checkCoverage(input, { now, days: Number(opt.days ?? 14), sinceHours: Number(opt['since-hours'] ?? 48) })));
  const config = JSON.parse(readFileSync(opt.checklists ?? DEFAULT_CHECKLISTS, 'utf8'));
  const merged = new Set(input.prs.filter((p) => p.merged_at).map((p) => p.number));
  console.log(formatPlanReport({
    plan: checkPlanLines({ config, rows: input.rows, fixplans: input.plans }),
    waiting: waitingRows(input.rows, merged),
    abhay: needsAbhay(input.rows, now),
    unproved: closedWithoutProof(input.decisions, input.rows),
  }));
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
