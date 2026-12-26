// Checks the hand release review made and the brief did not (C39, 27 Dec 2026): the review starts 2 h before the
// cut, the documents of current IPOs are read by the new reader, and what a merge-only head adds.
import { execFileSync } from 'node:child_process';

import { cutTiming } from './review-mechanical.mjs';

const same = (a, b) => typeof a === 'string' && a.length >= 9 && (b.startsWith(a) || a.startsWith(b));

// A release review record is not read here: only what a review of this PR, or of its named members, covered.
/** (pull, its covered heads) -> the hand-made commits on the PR beyond those heads and what main already had. */
export function handEditedFrom({ before, fetched, present, cwd }) {
  return (pull, heads) => handEditedSince(fetched(pull), [...new Set(heads.filter(present))], before(pull), cwd);
}

/** OD-200: the earliest release review of exactly this sha, against when its release branch was made. */
export function judgeReviewTiming({ records, candidate, branchCreated, plannedCut }) {
  const starts = records.filter((r) => r.stage === 'REL' && same(r.sha, candidate) && r.started).map((r) => r.started).sort((a, b) => Date.parse(a) - Date.parse(b));
  if (!starts.length) return { ok: false, why: `no release review record with a start time names ${candidate.slice(0, 12)}` };
  return cutTiming({ started: starts[0], plannedCut, branchCreated });
}

const FLOOR = /^\s*'(extract_filing\.py@[^']+)':\s*\[([^\]]*)\]/gm;
const floorsOf = (text) => [...text.matchAll(FLOOR)].map((m) => [m[1], [...m[2].matchAll(/'([A-Z_]+)'/g)].map((t) => t[1])]);

/** Document type -> the newest reader version the candidate adds over what production has. */
export function versionSteps(prodText, candidateText) {
  const had = new Set(floorsOf(prodText).map(([v]) => v));
  const added = floorsOf(candidateText);
  if (!added.length) throw new Error('no reader version floors could be read from the candidate');
  const out = {};
  for (const [version, types] of added) if (!had.has(version)) for (const t of types) out[t] = version;
  return out;
}

const DAY = 86_400_000;

/** D177: open, upcoming, or closed within the last 7 days (IST calendar days). */
export function inRereadScope(ipo, now) {
  if (ipo.offeringType !== 'IPO') return false;
  if (ipo.status === 'OPEN' || ipo.status === 'UPCOMING') return true;
  if (!ipo.closeDate) return false;
  const today = Date.parse(new Date(now + 5.5 * 3_600_000).toISOString().slice(0, 10));
  return today - Date.parse(String(ipo.closeDate).slice(0, 10)) <= 7 * DAY;
}

/** slug -> its documents, from provenance reading logs given oldest first (a later read replaces an earlier one). */
export function parseReadings(logs) {
  const out = new Map();
  for (const log of logs) {
    let docs = null;
    for (const raw of log.split('\n')) {
      const line = raw.replace(/^\S+Z /, '');
      const head = /^===== ([a-z0-9-]+) =====$/.exec(line.trim());
      if (head) {
        docs = [];
        out.set(head[1], docs);
        continue;
      }
      const doc = /^ {2}document (\{.*\})\s*$/.exec(line);
      if (doc && docs) docs.push(JSON.parse(doc[1]));
    }
  }
  return out;
}

export function judgeReread({ required, scope, readings }) {
  if (!Object.keys(required).length) return { ok: true, status: 'PASS', lines: ['the candidate takes no reader version step'] };
  if (!scope.length) return { ok: false, status: 'NOT RUN', lines: ['no current IPO was listed, so nothing was proven read'] };
  const unread = [];
  const unfinished = [];
  const bare = [];
  for (const slug of scope) {
    const docs = readings.get(slug);
    if (!docs) {
      unread.push(`${slug}: not in any reading`);
      continue;
    }
    if (!docs.length) bare.push(`${slug}: has no document at all, so none was read`);
    for (const d of docs) {
      const need = required[d.type];
      if (!need || d.is_active === false) continue;
      if (d.version === undefined) unread.push(`${slug}: the reading does not print the reader version`);
      else if (!d.version || d.version < need) unfinished.push(`${slug}: ${d.type} read by ${d.version ?? 'no version'}, needs ${need}`);
      // The printed version can be the type's, not this document's, so an unfinished read is never taken as done.
      else if (d.extraction_status !== 'COMPLETED') unfinished.push(`${slug}: ${d.type} is ${d.extraction_status ?? 'of unknown status'}, not read`);
    }
  }
  const lines = [...new Set([...unfinished, ...unread])];
  if (!lines.length) return { ok: true, status: 'PASS', lines: [`every document of ${scope.length} current IPOs is read by the new version`, ...bare] };
  return { ok: false, status: unfinished.length ? 'FAIL' : 'NOT RUN', lines: [...lines, ...bare] };
}

/**
 * The commits between the reviewed heads (and what main already had) and `head` that changed something by hand:
 * any ordinary commit, or a merge whose result differs from the automatic merge. Empty = nothing unreviewed.
 */
export function handEditedSince(head, reviewed, trunk, cwd = process.cwd()) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
  const commits = git('rev-list', '--parents', head, '--not', trunk, ...reviewed).split('\n').filter(Boolean);
  return commits
    .map((l) => l.split(' '))
    .filter(([sha, ...parents]) => parents.length !== 2 || git('show', '--remerge-diff', '--format=', sha) !== '')
    .map(([sha]) => sha);
}
