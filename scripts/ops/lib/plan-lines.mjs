// Three daily checks beside the decision check (E-proc-plan-line-check, D79): approved plan lines no task carries,
// tracker rows whose text has been overtaken, and decisions "covered" by a row closed without proof.
//
// Free-text matching of plan lines to rows is unreliable, so every commitment has an id in a checklist beside the plan:
//   # plan: <plan file name> sha256:<first 12 of the plan file>
//   PL-DOC-101 | what was promised
//   PL-DOC-102 | what was promised | closed: why no task is needed
// A line is covered when a tracker row contains its id (field `plan_lines`), or it is `closed:` with a reason.
// Lines of an approved fixplan/<module> are already numbered: the id is <module>:<pr id>, e.g. M-DOC:1c.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isDone } from './tracker-rows.mjs';

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (text, id) => new RegExp(`(?<![\\w:-])${escape(id)}(?![\\w-]|\\.\\d)`).test(text);
export const planSha = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);

export function parseChecklist(text) {
  const head = /^#\s*plan:\s*(\S+)\s+sha256:([0-9a-f]{12})/m.exec(text);
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const [id, what = '', note = ''] = l.split('|').map((part) => part.trim());
    return { id, what, closed: /^closed:\s*\S/i.test(note) };
  });
  return { plan: head?.[1], sha: head?.[2], lines };
}

// Returns { missing: [ids], unreadable: [strings], changed: [plan paths], unlisted: [plan paths] }.
export function checkPlanLines({ config, rows, fixplans }, { read = (p) => readFileSync(p, 'utf8'), list = readdirSync } = {}) {
  const rowTexts = rows.map((r) => JSON.stringify(r));
  const carried = (id) => rowTexts.some((t) => mentions(t, id));
  const out = { missing: [], unreadable: [], changed: [], unlisted: [] };
  const listed = new Set();
  const planDirs = new Set();

  for (const path of config.checklists) {
    let checklist;
    try {
      checklist = parseChecklist(read(path));
    } catch (error) {
      out.unreadable.push(`${path} (${error.code ?? error.message})`);
      continue;
    }
    if (!checklist.plan || !checklist.lines.length) {
      out.unreadable.push(`${path} (no "# plan:" header or no lines)`);
      continue;
    }
    const planPath = join(dirname(path), checklist.plan);
    listed.add(planPath);
    planDirs.add(dirname(dirname(planPath)));
    try {
      if (planSha(read(planPath)) !== checklist.sha) out.changed.push(planPath);
    } catch (error) {
      out.unreadable.push(`${planPath} (${error.code ?? error.message})`);
    }
    out.missing.push(...checklist.lines.filter((l) => !l.closed && !carried(l.id)).map((l) => l.id));
  }

  for (const module of config.fixplans) {
    const doc = fixplans.find((p) => p.id === module);
    if (!doc?.prs?.length) {
      out.unreadable.push(`fixplan/${module} (missing or has no prs)`);
      continue;
    }
    for (const pr of doc.prs) {
      const state = String(pr.state ?? '');
      const delivered = /\bmerged\b|on production/i.test(state);
      const namesRow = rows.some((r) => r.id.startsWith('E-') && mentions(state, r.id));
      if (!delivered && !namesRow && !carried(`${module}:${pr.id}`)) out.missing.push(`${module}:${pr.id}`);
    }
  }

  // A new approved plan must not stay invisible because nobody added it to the config.
  for (const root of planDirs) {
    let files = [];
    try {
      files = list(root, { recursive: true }).map(String);
    } catch (error) {
      out.unreadable.push(`${root} (${error.code ?? error.message})`);
    }
    for (const file of files) {
      const date = /\d{4}-\d{2}-\d{2}/.exec(basename(file))?.[0];
      if (/plan.*\.md$/i.test(basename(file)) && date >= config.plansSince && !listed.has(join(root, file))) out.unlisted.push(join(root, file));
    }
  }
  return out;
}

// "after PR 2043 and 2037 merge", "blocked: same files as PR 2040": a wait that names PRs.
const WAIT = /\b(?:blocked (?:on|by|with)|blocked:[^.;(]{0,30}?|waits? (?:for|on)|waiting (?:for|on)|same files as|unblocks when|unblocks with|needs|after|once|start when)\s+(?:the\s+)?PRs?\s*#?(\d{4}(?:\s*(?:,|and|\+|&)\s*(?:PR\s*)?#?\d{4})*)/gi;
// Waiting for a release or a proof is a real wait even after the merge; so is a second blocker that is a row.
const STILL_OPEN = /^[^.;]{0,30}?\b(?:live|release|released|deploy|deployed|on prod|on the prod|on staging|repair|reading|dry run|proof|proven|train|row\s+[A-Z])/i;

export function waitsOnMergedPr(row, merged) {
  for (const field of ['status', 'next_step', 'triage']) {
    const text = String(row[field] ?? '');
    for (const m of text.matchAll(WAIT)) {
      if (STILL_OPEN.test(text.slice(m.index + m[0].length))) continue;
      const prs = m[1].match(/\d{4}/g).map(Number);
      if (prs.every((n) => merged.has(n))) return { field, prs };
    }
  }
  return null;
}

export const waitingRows = (rows, merged) => rows.filter((r) => !isDone(r) && waitsOnMergedPr(r, merged));

// Rows flagged for Abhay for more than `days`. A row with no date for the flag is listed: unknown age is not new.
export function needsAbhay(rows, now, days = 2) {
  return rows.filter((r) => {
    if (String(r.needs_abhay).toLowerCase() !== 'true' || isDone(r)) return false;
    const since = Date.parse(String(r.needs_abhay_since ?? r.created ?? '').replace(/,?\s*(\d{1,2}:\d{2})?\s*IST.*$/, ''));
    return !Number.isFinite(since) || now.getTime() - since > days * 86_400_000;
  });
}

const hasProof = (r) => Object.entries(r).some(([k, v]) => /proof/i.test(k) && String(v ?? '').trim())
  || /\b(verified|proven)\b|not-doing|duplicate/i.test(String(r.status ?? ''));

export function closedWithoutProof(decisions, rows) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return decisions.flatMap((d) => {
    if (!/^decided/i.test(String(d.status ?? ''))) return [];
    const covered = [d.covered_by].flat().join(' ');
    const bad = rows.filter((r) => r.id !== d.id && mentions(covered, r.id) && isDone(byId.get(r.id)) && !hasProof(r));
    return bad.length ? [`${d.id}>${bad.map((r) => r.id).join('+')}`] : [];
  });
}
