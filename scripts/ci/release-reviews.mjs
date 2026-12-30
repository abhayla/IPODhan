// The tracker's review records, as the release brief reads them. A script cannot read the tracker, so the thread
// that runs the release exports the "reviews" collection (db_query with as_file, every page) and passes the files
// with --reviews. A "Review: PASS" line in a PR body is a claim; only a record here counts.
//
// A GitHub runner cannot read the tracker either, so the same files reach release-brief.yml on a branch that holds
// only them (requirement 14.5). The repository is public: every file is cut down to what the checks read.
//   node scripts/ci/release-reviews.mjs pack --candidate <sha> --out <dir> [--reviews <file> ...] [--known-red <file>]
//       [--tests-prod <file>] [--tests-candidate <file>] [--last-old-tests <file>|none] [--live-values <file>] [--push]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { readKnownRed } from './release-known-red.mjs';

export const MAX_EXPORT_AGE_H = 24;

/** One JSON document per line, as db_query saves them ({id, data, updatedAt}). A line that is not one is refused. */
export function readReviews(files) {
  const records = [];
  for (const file of files) {
    for (const line of readFileSync(file, 'utf8').split('\n').filter((l) => l.trim())) {
      const doc = JSON.parse(line);
      if (!doc?.id || !doc.data) throw new Error(`${file}: a line is not a review record (no id or data)`);
      records.push({ ...doc.data, id: doc.id, updatedAt: doc.updatedAt ?? '' });
    }
  }
  return records;
}

export const newestRecord = (records) => records.reduce((a, r) => (r.updatedAt > a ? r.updatedAt : a), '');

/** Why the export cannot be judged from, or null. */
export function exportProblem(records, now = Date.now()) {
  if (!records.length) return 'no review records were given (--reviews): nothing can be proven reviewed';
  const age = (now - Date.parse(newestRecord(records))) / 3_600_000;
  return age <= MAX_EXPORT_AGE_H ? null : `the newest review record is ${Number.isNaN(age) ? 'undated' : `${age.toFixed(0)} h old`}: export the records again`;
}

/** A warning when the export was taken before the candidate existed, so later records cannot be in it. */
export function staleExportWarning(newest, candidateTime) {
  const at = Date.parse(newest);
  if (Number.isNaN(at)) return 'the review export is undated: export the records again';
  return at < Date.parse(candidateTime) ? `the newest review record (${newest}) is older than the candidate: export the records again, or reviews made since will be missing` : null;
}

const sameSha = (a, b) => a.length >= 9 && (b.startsWith(a) || a.startsWith(b));
// A record's own day and round, never updatedAt: records are edited after the fact. On a tie the refusal counts.
const order = (r) => [r.id.slice(0, 8), String(Number(/-(\d+)$/.exec(r.id)?.[1] ?? 0)).padStart(3, '0'), /^(PASS|GO)\b/.test(String(r.verdict)) ? 0 : 1].join('|');
export const latest = (list) => [...list].sort((a, b) => order(a).localeCompare(order(b))).at(-1);
export const latestFor = (records, number) => latest(records.filter((r) => /^R($|\W)/.test(r.stage ?? '') && typeof r.sha === 'string' && numbersIn(r.pr).includes(number)));
export const numbersIn = (pr) => (String(pr ?? '').match(/\b\d{3,6}\b/g) ?? []).map(Number);
export const groupMembers = (body) => numbersIn(/^\s*Group members:(.*)$/im.exec(body ?? '')?.[1]);

/**
 * The review of one PR's final head: {ok, why}. It is covered by a code review record (stage R) on that head, or
 * by a group's record on a commit that contains the head, where the record or the group PR's "Group members:"
 * line names this PR. The newest such record decides.
 */
export function reviewOf(pull, records, pulls, contains) {
  const head = pull.head.sha;
  const code = records.filter((r) => /^R($|\W)/.test(r.stage ?? '') && typeof r.sha === 'string');
  const covers = (r) => {
    if (sameSha(r.sha, head)) return true;
    const group = pulls.filter((p) => p.number !== pull.number && sameSha(r.sha, p.head.sha));
    const named = numbersIn(r.pr).includes(pull.number) || group.some((p) => groupMembers(p.body).includes(pull.number));
    return named && contains(head, r.sha);
  };
  const best = latest(code.filter(covers));
  if (best) {
    const ok = String(best.verdict).startsWith('PASS');
    return { ok, refused: !ok, why: `${best.verdict} ${best.id} at ${best.sha.slice(0, 12)}` };
  }
  const other = latest(code.filter((r) => numbersIn(r.pr).includes(pull.number)));
  return { ok: false, why: `no review record at head ${head.slice(0, 12)}${other ? ` (latest for this PR: ${other.verdict} ${other.id} at ${String(other.sha).slice(0, 12)})` : ''}` };
}

// ---- the inputs a runner is given ----

const pick = (from, keys) => Object.fromEntries(keys.filter((k) => from?.[k] !== undefined).map((k) => [k, from[k]]));
const short = (v) => (typeof v === 'string' ? v.slice(0, 80) : v);

const publicReview = ({ id, updatedAt, ...d }) => ({
  id,
  updatedAt,
  data: Object.fromEntries(Object.entries(pick(d, ['stage', 'sha', 'pr', 'verdict', 'go_at', 'proof_done', 'audit_done', 'blockers'])).map(([k, v]) => [k, short(v)])),
});

// The checks only ask whether a cause is written, so its words stay on the tracker.
const publicKnown = (e) => ({ ...pick(e, ['check', 'item', 'items', 'site', 'row', 'owner']), cause: typeof e.cause === 'string' && e.cause.trim() ? 'see the row' : '' });

const INPUTS = {
  reviews: { file: 'reviews.txt' },
  'known-red': { file: 'known-red.txt' },
  'tests-prod': { file: 'tests-prod.json', cut: (l) => ({ ...pick(l, ['sha', 'listed', 'declared_skipped']), results: (l.results ?? []).map((r) => pick(r, ['size', 'name', 'status'])) }) },
  'tests-candidate': { file: 'tests-candidate.json', cut: (l) => INPUTS['tests-prod'].cut(l) },
  'last-old-tests': { file: 'last-old-tests.json', cut: (l) => pick(l, ['candidate', 'items']) },
  'live-values': {
    file: 'live-values.json',
    cut: (r) => ({
      ...pick(r, ['head', 'base', 'takenAt', 'verdict', 'partial', 'slugs', 'unexercised', 'unjudged']),
      findings: (r.findings ?? []).map((f) => pick(f, ['verdict', 'at', 'why'])),
    }),
  },
};

export function packInputs({ candidate, reviews = [], knownRed, testsProd, testsCandidate, lastOld, liveValues, outDir }) {
  if (!/^[0-9a-f]{40}$/.test(candidate ?? '')) throw new Error('--candidate must be the full sha');
  mkdirSync(outDir, { recursive: true });
  const manifest = { candidate, files: [] };
  const write = (flag, text) => {
    writeFileSync(join(outDir, INPUTS[flag].file), text);
    manifest.files.push(flag);
  };
  if (reviews.length) write('reviews', readReviews(reviews).map((r) => JSON.stringify(publicReview(r))).join('\n'));
  if (knownRed) write('known-red', JSON.stringify({ data: { known_red: readKnownRed(knownRed).map(publicKnown) } }));
  if (lastOld === 'none') manifest.firstOldList = true;
  for (const [flag, source] of [['tests-prod', testsProd], ['tests-candidate', testsCandidate], ['last-old-tests', lastOld === 'none' ? undefined : lastOld], ['live-values', liveValues]]) {
    if (source) write(flag, JSON.stringify(INPUTS[flag].cut(JSON.parse(readFileSync(source, 'utf8')))));
  }
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest));
  return manifest;
}

/** The brief's flags for a packed folder. Anything wrong leaves the flag unset, so its check reads INPUT MISSING. */
export function inputArgs(dir, candidate) {
  const none = (why) => ({ args: {}, warnings: [`no inputs were read: ${why}`] });
  const manifestFile = join(dir, 'manifest.json');
  if (!existsSync(manifestFile)) return none(`no manifest.json in ${dir}`);
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  if (manifest.candidate !== candidate) return none(`they were packed for ${String(manifest.candidate).slice(0, 12)}, not ${candidate.slice(0, 12)}`);
  const args = {};
  for (const flag of manifest.files) {
    const file = INPUTS[flag] && resolve(dir, INPUTS[flag].file);
    if (file && existsSync(file)) args[flag] = flag === 'reviews' ? [file] : file;
  }
  if (manifest.firstOldList) args['last-old-tests'] = 'none';
  return { args, warnings: [] };
}

/** Puts the folder alone on the branch release-inputs/<candidate>: no workflow file is on it, so nothing runs. */
export function pushInputs(dir, candidate, { cwd = process.cwd(), remote = 'origin' } = {}) {
  const git = (args, input) => execFileSync('git', args, { cwd, encoding: 'utf8', input }).trim();
  const entries = readdirSync(dir).sort().map((name) => `100644 blob ${git(['hash-object', '-w', resolve(dir, name)])}\t${name}`);
  const tree = git(['mktree'], `${entries.join('\n')}\n`);
  const commit = git(['commit-tree', tree, '-m', `chore: release check inputs for ${candidate.slice(0, 12)}`]);
  const branch = `release-inputs/${candidate.slice(0, 12)}-${commit.slice(0, 8)}`;
  git(['push', '-q', remote, `${commit}:refs/heads/${branch}`]);
  return branch;
}

function cli() {
  const { values: a, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      candidate: { type: 'string' }, out: { type: 'string' }, push: { type: 'boolean', default: false },
      reviews: { type: 'string', multiple: true, default: [] }, 'known-red': { type: 'string' },
      'tests-prod': { type: 'string' }, 'tests-candidate': { type: 'string' }, 'last-old-tests': { type: 'string' }, 'live-values': { type: 'string' },
    },
  });
  if (positionals[0] !== 'pack' || !a.candidate || !a.out) throw new Error('usage: release-reviews.mjs pack --candidate <sha> --out <dir> [inputs] [--push]');
  const manifest = packInputs({
    candidate: a.candidate, reviews: a.reviews, knownRed: a['known-red'], testsProd: a['tests-prod'],
    testsCandidate: a['tests-candidate'], lastOld: a['last-old-tests'], liveValues: a['live-values'], outDir: a.out,
  });
  console.log(`packed ${manifest.files.join(', ') || 'nothing'} into ${a.out}`);
  if (a.push) console.log(`inputs=${pushInputs(a.out, a.candidate)}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    cli();
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}
