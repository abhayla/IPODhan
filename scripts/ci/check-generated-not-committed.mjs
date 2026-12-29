#!/usr/bin/env node
// Row E-ci-runner-queue: these files are built where they are used. Committing one again makes open PRs conflict, so the
// required check fails a PR whose diff adds or changes one (deleting it is fine).
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const GENERATED = ['docs/design/board/index.html', 'docs/design/board/plan-sections.generated.html'];

export function committed(files) {
  return files.filter((f) => f.status !== 'removed' && GENERATED.includes(f.filename)).map((f) => f.filename);
}

// A join PR (merge commit, no content change) has no changed file. That is accepted only when GitHub's own count also says 0,
// so an empty or failed file read of a PR that does change files still stops here.
export function emptyReadIsReal(files, changedFiles) {
  return files.length > 0 || changedFiles === 0;
}

function main() {
  const { REPO, PR_NUMBER } = process.env;
  if (!REPO || !PR_NUMBER) throw new Error('REPO and PR_NUMBER are required');
  const out = execFileSync('gh', ['api', '--paginate', `repos/${REPO}/pulls/${PR_NUMBER}/files?per_page=100`, '--jq', '.[] | [.status, .filename] | @tsv'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const files = out.split('\n').filter(Boolean).map((l) => { const [status, filename] = l.split('\t'); return { status, filename }; });
  const changed = Number(execFileSync('gh', ['api', `repos/${REPO}/pulls/${PR_NUMBER}`, '--jq', '.changed_files'], { encoding: 'utf8' }).trim() || NaN);
  if (!emptyReadIsReal(files, changed)) throw new Error(`read no changed files for this PR (GitHub counts ${changed})`);
  const bad = committed(files);
  if (bad.length) {
    console.log(`FAIL: generated files must not be committed: ${bad.join(', ')}. Run: git rm --cached ${bad.join(' ')}`);
    process.exit(1);
  }
  console.log('PASS: no generated board file is committed');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
