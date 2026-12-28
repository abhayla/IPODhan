#!/usr/bin/env node
// Row E-docs-only-checks: the one map from changed files to the checks a PR needs, read by the required
// "Review lines" job. A file that matches no entry, and anything that cannot be read, gets 'all' (every check).
// The list comes from git, not the API, so it has no page limit and no 300-file cut.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Documents that code, tests or PR Gate treat as input, where the document checks would not catch a bad edit.
const NOT_PLAIN_PREFIXES = ['docs/design/probes/', 'docs/reviews/failure-classes/', 'docs/reviews/detection-checks/'];
const NOT_PLAIN_FILES = ['docs/design/ipo-type-population.md'];

export const CHECKS_BY_FILE = [
  {
    kind: 'documents',
    matches: (p) => /^docs\/.+\.(md|txt|html)$/.test(p) && !p.includes('/fixtures/')
      && !NOT_PLAIN_PREFIXES.some((x) => p.startsWith(x)) && !NOT_PLAIN_FILES.includes(p),
  },
];

// Row E-checks-by-area: which parts of PR Gate a changed file needs. First match wins. 'shared' runs everything.
// A path that matches no entry also runs everything, and the deciding job fails until it is added here.
export const AREAS = [
  // Records that only checks which always run read (and unit tests found by run-cross-tree-tests.mjs).
  { area: 'records', match: /^(config\/fixture-provenance-baseline\.json$|docs\/reviews\/(failure-classes|detection-checks)(\/|\.json$|\.md$))/ },
  // Read across trees: web imports these from scraper/, and scraper imports web/lib.
  { area: 'shared', why: 'used by both the website and the scraper', match: /^(packages\/|web\/lib\/|scraper\/config\/|scraper\/src\/config\/|scraper\/src\/services\/extractor-version-floors\.ts$)/ },
  { area: 'shared', why: 'database', match: /^(web\/drizzle\/|database\/|scraper\/migrations\/)/ },
  { area: 'shared', why: 'settings', match: /^([^/]+$|web\/(?!middleware\.ts$)[^/]+$|scraper\/[^/]+$|scraper\/scripts\/requirements[^/]*$|config\/)/ },
  { area: 'shared', why: 'workflows, CI scripts and agent setup', match: /^(\.github|\.claude|\.husky|scripts|web\/scripts)\// },
  { area: 'shared', why: 'other tracked folder', match: /^(docs|evidence|fixes|img|test-results|\.sweep|\.bmad-core|\.bmad-infrastructure-devops|web\/docs|web\/\.t310-shots|scraper\/docs)\// },
  { area: 'website', match: /^web\/((app|components|contexts|hooks|providers|public|tests)\/|middleware\.ts$)/ },
  { area: 'reader', match: /^scraper\/(src|scripts|tests)\// },
];

// Scraper files that the deploy script tests read, so a change to one also runs them.
export const DEPLOY_TESTS_READ = /^(scraper\/src\/index\.ts|scraper\/src\/services\/filing-auto-persist\.ts|scraper\/src\/scripts\/validate-deployed-config\.ts|scraper\/scripts\/ocr_pages\.py)$/;

const PLAIN_FILE = '100644';

/** Entries of `git diff --raw -z --no-renames`; throws on anything else. */
export function parseRaw(out) {
  const parts = out.split('\0');
  if (parts.pop() !== '' || parts.length % 2 !== 0) throw new Error('unreadable file list');
  const entries = [];
  for (let i = 0; i < parts.length; i += 2) {
    const m = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])$/.exec(parts[i]);
    if (!m || !parts[i + 1]) throw new Error('unreadable file list');
    entries.push({ oldMode: m[1], newMode: m[2], status: m[3], path: parts[i + 1] });
  }
  return entries;
}

// Only an added or edited ordinary file can be a document: a deletion (so also a rename), a symlink, an
// executable or a submodule can change what code reads.
const isOrdinaryEdit = (e) => e.newMode === PLAIN_FILE
  && ((e.status === 'A' && e.oldMode === '000000') || (e.status === 'M' && e.oldMode === PLAIN_FILE));

/** The kind every entry shares, else 'all'. */
export function kindOf(entries) {
  const kinds = new Set(entries.map((e) => (isOrdinaryEdit(e) && CHECKS_BY_FILE.find((r) => r.matches(e.path))?.kind) || 'all'));
  return kinds.size === 1 ? [...kinds][0] : 'all';
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

// git prints '-' counts for a file it reads as binary; the secret scan sees no lines in such a file.
const hasBinary = (numstat) => numstat.split('\0').some((l) => l.startsWith('-\t'));

function kindOfDiff(cwd, ...range) {
  if (hasBinary(git(cwd, 'diff', '--numstat', '-z', '--no-renames', ...range, '--'))) return 'all';
  return kindOf(parseRaw(git(cwd, 'diff', '--raw', '-z', '--no-renames', ...range, '--')));
}

/** 'documents' | 'records' | 'website' | 'reader' | 'shared' | 'unmapped' for one changed file. */
export function areaOf(entry) {
  // A symlink or submodule can stand for anything.
  if ([entry.oldMode, entry.newMode].some((m) => m === '120000' || m === '160000')) return 'shared';
  if (CHECKS_BY_FILE[0].matches(entry.path)) return isOrdinaryEdit(entry) ? 'documents' : 'shared';
  return AREAS.find((a) => a.match.test(entry.path))?.area ?? 'unmapped';
}

/** What PR Gate must run for these entries. Renames arrive as a delete plus an add, so both paths count. */
export function planFor(entries, { everything = '' } = {}) {
  const files = entries.map((e) => ({ path: e.path, area: areaOf(e) }));
  const has = (area) => files.some((f) => f.area === area);
  const unmapped = files.filter((f) => f.area === 'unmapped').map((f) => f.path);
  let why = everything;
  if (!why && !files.length) why = 'no changed files could be listed';
  if (!why && unmapped.length) why = 'a file is not on the map';
  if (!why && has('shared')) why = `shared, database, settings or workflow file: ${files.find((f) => f.area === 'shared').path}`;
  // Documents and records add no code check; a change of them alone does not reach PR Gate, so run everything if it does.
  if (!why && !has('website') && !has('reader')) why = 'no website or scraper file changed';
  const all = Boolean(why);
  return {
    all,
    web: all || has('website'),
    reader: all || has('reader'),
    deploy: all || files.some((f) => DEPLOY_TESTS_READ.test(f.path)),
    why,
    unmapped,
  };
}

export function planForRange(base, head, options = {}, cwd = process.cwd()) {
  try {
    if (!/^[0-9a-f]{40}$/.test(head ?? '')) throw new Error('HEAD_SHA must be a full commit sha');
    if (git(cwd, 'merge-base', '--all', base, head).trim().split('\n').length !== 1) throw new Error('more than one merge base');
    return planFor(parseRaw(git(cwd, 'diff', '--raw', '-z', '--no-renames', `${base}...${head}`, '--')), options);
  } catch (e) {
    unreadable(e);
    return planFor([], { everything: 'the changed files could not be read' });
  }
}

export function summaryOf(plan) {
  if (plan.all) return [`All PR Gate checks run: ${plan.why}.`, ...plan.unmapped.map((p) => `Not on the map (add it to scripts/ci/checks-by-file.mjs): ${p}`)];
  const lines = [`Changed: ${[plan.web && 'website', plan.reader && 'reader and scraper'].filter(Boolean).join(' and ')}.`];
  if (!plan.web) lines.push('Skipped: website lint, type-check, unit tests and build (no website or shared file changed). Website tests that read scraper files still run.');
  if (!plan.reader) lines.push('Skipped: scraper type-checks and unit tests, scraper integration tests and Python tests (no scraper or shared file changed). Scraper tests that read website files still run.');
  if (!plan.deploy) lines.push('Skipped: deploy script tests (no deploy script, setting or file they read changed).');
  return lines;
}

const unreadable = (e) => {
  console.error(`checks-by-file: ${String(e.message).split('\n')[0]}; every check runs`);
  return 'all';
};

export function kindOfRange(base, head, cwd = process.cwd()) {
  try {
    if (!/^[0-9a-f]{40}$/.test(head ?? '')) throw new Error('HEAD_SHA must be a full commit sha');
    // With several merge bases the three-dot diff picks one and can hide what the merge would undo on main.
    if (git(cwd, 'merge-base', '--all', base, head).trim().split('\n').length !== 1) throw new Error('more than one merge base');
    return kindOfDiff(cwd, `${base}...${head}`);
  } catch (e) {
    return unreadable(e);
  }
}

/** What an uncommitted merge would change on the checked-out branch. */
export function kindOfMerge(cwd = process.cwd()) {
  try {
    return kindOfDiff(cwd, '--cached', 'HEAD');
  } catch (e) {
    return unreadable(e);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.argv.includes('--areas')) {
    const everything = process.env.EVERYTHING || '';
    const plan = planForRange(process.env.BASE, process.env.HEAD_SHA, { everything });
    for (const k of ['all', 'web', 'reader', 'deploy']) console.log(`${k}=${plan[k]}`);
    for (const line of summaryOf(plan)) console.error(line);
    if (plan.unmapped.length) process.exitCode = 1;
  } else if (process.argv.includes('--merged')) {
    const kind = kindOfMerge();
    console.log(`merge changes: ${kind}`);
    if (kind !== 'documents') process.exit(1);
  } else console.log(`kind=${kindOfRange(process.env.BASE, process.env.HEAD_SHA)}`);
}
