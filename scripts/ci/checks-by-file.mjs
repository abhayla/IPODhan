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

export function kindOfRange(base, head, cwd = process.cwd()) {
  try {
    if (!/^[0-9a-f]{40}$/.test(head ?? '')) throw new Error('HEAD_SHA must be a full commit sha');
    const out = execFileSync('git', ['diff', '--raw', '-z', '--no-renames', `${base}...${head}`, '--'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return kindOf(parseRaw(out));
  } catch (e) {
    console.error(`checks-by-file: ${String(e.message).split('\n')[0]}; every check runs`);
    return 'all';
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log(`kind=${kindOfRange(process.env.BASE, process.env.HEAD_SHA)}`);
}
