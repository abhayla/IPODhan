// Release review input (rule .claude/rules/independent-review.md, REL = intersections only).
// Lists files touched by 2+ PRs between the prod sha and the release head, and PRs without an Opus PASS line.
// Pure functions plus a tiny CLI. Builtins only.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function prNumber(subject) {
  const m = /\(#(\d+)\)\s*$/.exec(subject);
  return m ? Number(m[1]) : null;
}

// commits: [{ pr, files: [] }]. A file edited by two commits of the same PR is not an overlap.
export function overlaps(commits) {
  const byFile = new Map();
  for (const c of commits) {
    for (const f of c.files) {
      if (!byFile.has(f)) byFile.set(f, new Set());
      byFile.get(f).add(c.pr);
    }
  }
  return [...byFile].filter(([, prs]) => prs.size >= 2).map(([file, prs]) => ({ file, prs: [...prs].sort((a, b) => a - b) })).sort((a, b) => a.file.localeCompare(b.file));
}

export function hasOpusPass(body) {
  return /Review:\s*PASS\s*@\s*[0-9a-f]{7,40}/i.test(body ?? '');
}

export function isExemptBody(body) {
  return /Review tier:\s*exempt/i.test(body ?? '');
}

// bodies: { [pr]: bodyText }. A PR with no body is unreviewed: absence is never read as a pass.
export function unreviewed(prs, bodies) {
  return prs.filter((n) => !(hasOpusPass(bodies[n]) || isExemptBody(bodies[n])));
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

export function readCommits(prodSha, head) {
  const out = git(['log', '--no-merges', '--format=%x00%H%x01%s', '--name-only', `${prodSha}..${head}`]);
  const commits = [];
  for (const block of out.split('\0').slice(1)) {
    const [header, ...rest] = block.split('\n');
    const [sha, subject] = header.split('\x01');
    commits.push({ sha, pr: prNumber(subject), subject, files: rest.filter(Boolean) });
  }
  return commits;
}

function prBody(n) {
  try {
    return JSON.parse(execFileSync('gh', ['api', `repos/abhayla/IPODhan/pulls/${n}`], { encoding: 'utf8' })).body ?? '';
  } catch (err) {
    console.error(`PR #${n} body unreadable (${err.message.split('\n')[0]}): counted as UNREVIEWED`);
    return '';
  }
}

async function main() {
  const [prodSha, head = 'origin/main'] = process.argv.slice(2);
  if (!prodSha) {
    console.error('usage: node scripts/ci/release-overlap.mjs <prod-sha> [head=origin/main]');
    process.exit(2);
  }
  const all = readCommits(prodSha, head);
  const noPr = all.filter((c) => c.pr === null).map((c) => c.sha.slice(0, 12));
  const commits = all.filter((c) => c.pr !== null);
  const prs = [...new Set(commits.map((c) => c.pr))].sort((a, b) => a - b);
  const bodies = Object.fromEntries(prs.map((n) => [n, prBody(n)]));
  console.log(`PRS ${prs.length}: ${prs.map((n) => `#${n}`).join(' ')}`);
  console.log(`COMMITS_WITHOUT_PR ${noPr.length}: ${noPr.join(' ') || 'none'}`);
  const ov = overlaps(commits);
  console.log(`OVERLAPS ${ov.length}`);
  for (const o of ov) console.log(`  ${o.file}: ${o.prs.map((n) => `#${n}`).join(' ')}`);
  const un = unreviewed(prs, bodies);
  console.log(`UNREVIEWED ${un.length}: ${un.map((n) => `#${n}`).join(' ') || 'none'}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
