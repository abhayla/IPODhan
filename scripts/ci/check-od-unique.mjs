#!/usr/bin/env node
// Row E-ci-runner-queue: owner-decision numbers must stay unique. Two PRs can each add "OD-290" in different places of
// the spec and merge without a text conflict, so the required check compares this PR's NEW ids with main as it is now.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const SPEC = 'docs/design/data-sourcing-pull-model.md';

export function odIds(md) {
  return [...md.matchAll(/^\|\s*(OD-\d+)\s*\|/gm)].map((m) => m[1]);
}

export function clashes({ base, head, main }) {
  const inBase = new Set(odIds(base));
  const inMain = new Set(odIds(main));
  const added = odIds(head).filter((id) => !inBase.has(id));
  const twice = added.filter((id, i) => added.indexOf(id) !== i);
  return [...new Set([...twice, ...added.filter((id) => inMain.has(id))])];
}

/** Decision rows this PR removes: in the spec where the branch left main, gone at its head. */
export function dropped({ base, head }) {
  const inHead = new Set(odIds(head));
  return [...new Set(odIds(base).filter((id) => !inHead.has(id)))];
}

function main() {
  const { REPO, HEAD_SHA } = process.env;
  if (!REPO || !HEAD_SHA) throw new Error('REPO and HEAD_SHA are required');
  const gh = (args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const spec = (ref) => gh(['-H', 'Accept: application/vnd.github.raw+json', `repos/${REPO}/contents/${SPEC}?ref=${ref}`]);
  const baseSha = JSON.parse(gh([`repos/${REPO}/compare/main...${HEAD_SHA}`])).merge_base_commit.sha;
  const base = spec(baseSha);
  const head = spec(HEAD_SHA);
  const gone = dropped({ base, head });
  if (gone.length) {
    console.log(`FAIL: ${gone.join(', ')} would be removed from the spec. Put the row back; a decision is changed by a new row, never deleted.`);
    process.exit(1);
  }
  const bad = clashes({ base, head, main: spec('main') });
  if (bad.length) {
    console.log(`FAIL: ${bad.join(', ')} is already used on main or added twice here. Merge main and take the next free number.`);
    process.exit(1);
  }
  console.log('PASS: no owner-decision row is dropped and no added number is taken');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
