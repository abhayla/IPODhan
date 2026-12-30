#!/usr/bin/env node
// Row E-ci-runner-queue: these files are built where they are used. Committing one again makes open PRs conflict, so the
// required check fails a PR whose diff adds or changes one (deleting it is fine).
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const GENERATED = ['docs/design/board/index.html', 'docs/design/board/plan-sections.generated.html'];

export function committed(files) {
  return files.filter((f) => f.status !== 'removed' && GENERATED.includes(f.filename)).map((f) => f.filename);
}

// The file list is trusted only when its length equals GitHub's own changed_files for the same head. A join PR (merge commit,
// no content change) lists 0 of 0; a failed or partial read, a missing number or a moved head stops here.
export function readFault(files, before, after) {
  if (!before.head || before.head !== after.head) return `the head moved while reading (${before.head} -> ${after.head})`;
  if (!Number.isInteger(before.changed) || before.changed !== after.changed) return 'GitHub gave no steady changed_files number';
  if (files.length !== before.changed) return `listed ${files.length} changed files, GitHub counts ${before.changed}`;
  return null;
}

function main() {
  const { REPO, PR_NUMBER } = process.env;
  if (!REPO || !PR_NUMBER) throw new Error('REPO and PR_NUMBER are required');
  const api = (args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const read = () => {
    const pr = JSON.parse(api([`repos/${REPO}/pulls/${PR_NUMBER}`, '--jq', '{head: .head.sha, changed: .changed_files}']));
    return { head: pr.head, changed: pr.changed };
  };
  const before = read();
  const out = api(['--paginate', `repos/${REPO}/pulls/${PR_NUMBER}/files?per_page=100`, '--jq', '.[] | [.status, .filename] | @tsv']);
  const files = out.split('\n').filter(Boolean).map((l) => { const [status, filename] = l.split('\t'); return { status, filename }; });
  const fault = readFault(files, before, read());
  if (fault) throw new Error(`could not read the changed files of this PR: ${fault}`);
  const bad = committed(files);
  if (bad.length) {
    console.log(`FAIL: generated files must not be committed: ${bad.join(', ')}. Run: git rm --cached ${bad.join(' ')}`);
    process.exit(1);
  }
  console.log('PASS: no generated board file is committed');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
