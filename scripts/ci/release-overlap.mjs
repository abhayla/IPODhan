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
  return /^\s*Review tier:\s*exempt/im.test(body ?? '');
}

// bodies: { [pr]: bodyText }. A PR with no body is unreviewed: absence is never read as a pass.
export function unreviewed(prs, bodies) {
  return prs.filter((n) => !(hasOpusPass(bodies[n]) || isExemptBody(bodies[n])));
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

// A group merge puts its members on main as ordinary commits under one merge commit, so the release is read
// along main's own line: each entry is one unit that landed (a squash or a merge), with all its files.
export function prOfSubject(subject) {
  const m = /^Merge pull request #(\d+)\b/.exec(subject);
  return m ? Number(m[1]) : prNumber(subject);
}

export function readCommits(prodSha, head, cwd = process.cwd()) {
  const out = git(['log', '--first-parent', '--diff-merges=first-parent', '--format=%x00%H%x01%s', '--name-only', `${prodSha}..${head}`], cwd);
  const commits = [];
  for (const block of out.split('\0').slice(1)) {
    const [header, ...rest] = block.split('\n');
    const [sha, subject] = header.split('\x01');
    commits.push({ sha, pr: prOfSubject(subject), subject, files: rest.filter(Boolean) });
  }
  return commits;
}

export function releaseShas(prodSha, head, cwd = process.cwd()) {
  return new Set(git(['rev-list', `${prodSha}..${head}`], cwd).split('\n').filter(Boolean));
}

// pulls: closed PRs from the REST list. A PR is in the release when its head or merge commit is, which also
// finds the members of a group merge (they have no commit of their own on main), merged or closed.
export function pullsInRelease(pulls, shas) {
  return pulls
    .filter((p) => shas.has(p.head?.sha) || (p.merged_at && shas.has(p.merge_commit_sha)))
    .sort((a, b) => a.number - b.number);
}

// Which PR changed which file. A group merge is one unit on main, so two of its members changing one file would
// read as one PR: its files are split by the commits each member's head brought. Smallest member first, so a member
// stacked on another is charged only with its own commits; what no member brought stays with the unit's PR.
export function attributeFiles(units, pulls, cwd = process.cwd()) {
  const out = [];
  for (const unit of units) {
    const parents = git(['show', '-s', '--format=%P', unit.sha], cwd).trim().split(' ');
    if (parents.length < 2) {
      out.push({ ...unit, commits: unit.sha ? [unit.sha] : [] });
      continue;
    }
    const range = new Set(git(['rev-list', '--no-merges', `${parents[0]}..${unit.sha}`], cwd).split('\n').filter(Boolean));
    const members = pulls
      .filter((p) => p.number !== unit.pr && p.head?.sha)
      .map((p) => ({ pr: p.number, head: p.head.sha, own: null }))
      .filter((m) => range.has(m.head) || (isAncestor(m.head, unit.sha, cwd) && !isAncestor(m.head, parents[0], cwd)))
      .map((m) => ({ ...m, own: git(['rev-list', '--no-merges', m.head, `^${parents[0]}`], cwd).split('\n').filter((c) => range.has(c)) }))
      .sort((a, b) => a.own.length - b.own.length || a.pr - b.pr);
    const mark = out.length;
    const taken = new Set();
    for (const m of members) {
      const mine = m.own.filter((c) => !taken.has(c));
      mine.forEach((c) => taken.add(c));
      if (mine.length) out.push({ pr: m.pr, files: filesOf(mine, cwd), commits: mine });
    }
    const rest = [...range].filter((c) => !taken.has(c));
    // The unit's own PR also gets what only a merge commit changed (a conflict fix, or work committed as a
    // merge) and every file no member brought: a `--no-merges` reading loses both, and with them an overlap.
    const received = new Set(out.slice(mark).flatMap((e) => e.files));
    const inMerges = git(['log', '--merges', '--diff-merges=cc', '--format=', '--name-only', `${parents[0]}..${unit.sha}`], cwd).split('\n').filter(Boolean);
    const restFiles = rest.length ? filesOf(rest, cwd) : [];
    restFiles.forEach((f) => received.add(f));
    const own = [...new Set([...restFiles, ...inMerges, ...(unit.files ?? []).filter((f) => !received.has(f))])];
    if (own.length) out.push({ pr: unit.pr, sha: unit.sha, files: own, commits: rest });
  }
  return out;
}

// "Reverted" takes a PR out of the review check and the overlap list, so it needs positive proof: a commit in the
// range that says it reverts or takes out this PR, AND none of the lines the PR added left in its own file (short ones
// included) or moved, in the main, into another, AND every line it removed back.
// Anything less certain stays in both.
export function isReverted(number, commits, prodSha, candidate, cwd = process.cwd()) {
  if (!commits.length) return false;
  const names = new RegExp(`(#|\\bPR )${number}\\b`);
  const messages = git(['log', '--format=%B%x00', `${prodSha}..${candidate}`], cwd).split('\0');
  if (!messages.some((m) => /^\s*revert\b|\btakes? .*\bout\b|\bleaves the release\b/im.test(m) && names.test(m))) return false;
  const changes = new Map();
  let file = null;
  let inHunk = false;
  for (const line of git(['show', '--format=', '--no-renames', '--unified=0', ...commits], cwd).split('\n')) {
    const header = /^diff --git a\/(.+) b\/.+$/.exec(line);
    if (header) {
      file = header[1];
      inHunk = false;
      if (!changes.has(file)) changes.set(file, { added: new Set(), removed: new Set() });
    } else if (line.startsWith('@@')) inHunk = true;
    else if (file && inHunk && /^[+-]/.test(line) && line.slice(1).trim()) changes.get(file)[line[0] === '+' ? 'added' : 'removed'].add(line.slice(1));
  }
  const linesAt = (sha, f) => {
    try {
      return new Set(execFileSync('git', ['show', `${sha}:${f}`], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n'));
    } catch {
      return new Set(); // the file does not exist at that commit
    }
  };
  // A moved file keeps most of its lines in one other file; a single common line elsewhere (an import) does not.
  const touched = git(['diff', '--name-only', '--no-renames', prodSha, candidate], cwd).split('\n').filter(Boolean);
  const cache = new Map();
  const newIn = (g) => {
    if (!cache.has(g)) {
      const old = linesAt(prodSha, g);
      cache.set(g, new Set([...linesAt(candidate, g)].filter((l) => !old.has(l))));
    }
    return cache.get(g);
  };
  const moved = (f, lines) => lines.length > 0 && touched.some((g) => g !== f && lines.filter((l) => newIn(g).has(l)).length * 2 > lines.length);
  let added = 0;
  for (const [f, c] of changes) {
    const now = linesAt(candidate, f);
    const before = linesAt(prodSha, f);
    const mine = [...c.added].filter((l) => !before.has(l));
    added += mine.length;
    if (mine.some((l) => now.has(l)) || moved(f, mine.filter((l) => l.trim().length > 25))) return false;
    for (const l of c.removed) if (before.has(l) && !now.has(l)) return false;
  }
  return added > 0;
}

function filesOf(commits, cwd) {
  return [...new Set(git(['show', '--format=', '--name-only', ...commits], cwd).split('\n').filter(Boolean))];
}

export function isAncestor(a, b, cwd = process.cwd()) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', a, b], { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// getPage(n) returns page n (1-based, 100 per page) of closed PRs, newest update first. A PR merged after
// sinceIso was updated after it, so paging stops at the first page that reaches older updates.
export async function closedPullsSince(getPage, sinceIso) {
  const all = [];
  for (let page = 1; page <= 30; page += 1) {
    const batch = await getPage(page);
    all.push(...batch);
    if (batch.length < 100 || batch[batch.length - 1].updated_at < sinceIso) return all;
  }
  throw new Error(`more than 3000 closed PRs since ${sinceIso}: the release range is not credible`);
}

export function commitTimeIso(sha, cwd = process.cwd()) {
  return new Date(git(['show', '-s', '--format=%cI', sha], cwd).trim()).toISOString();
}

// The oldest moment a PR of this release can have merged: where the two lines parted. Production's own commit can
// be later (a release branch with its own fixes), and paging from it would drop PRs merged to main before that.
export function releaseSinceIso(prodSha, head, cwd = process.cwd()) {
  return commitTimeIso(git(['merge-base', prodSha, head], cwd).trim(), cwd);
}

export function assertUnitsListed(units, pulls) {
  const listed = new Set(pulls.map((p) => p.number));
  const missing = units.filter((u) => u.pr !== null && !listed.has(u.pr)).map((u) => `#${u.pr}`);
  if (missing.length) throw new Error(`merged into the release but missing from the PR list: ${missing.join(' ')}`);
}

const ghPage = (page) =>
  JSON.parse(execFileSync('gh', ['api', `repos/abhayla/IPODhan/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));

async function main() {
  const [prodSha, head = 'origin/main'] = process.argv.slice(2);
  if (!prodSha) {
    console.error('usage: node scripts/ci/release-overlap.mjs <prod-sha> [head=origin/main]');
    process.exit(2);
  }
  const all = readCommits(prodSha, head);
  const noPr = all.filter((c) => c.pr === null).map((c) => c.sha.slice(0, 12));
  const commits = all.filter((c) => c.pr !== null);
  const pulls = pullsInRelease(await closedPullsSince(ghPage, releaseSinceIso(prodSha, head)), releaseShas(prodSha, head));
  assertUnitsListed(commits, pulls);
  const prs = [...new Set([...commits.map((c) => c.pr), ...pulls.map((p) => p.number)])].sort((a, b) => a - b);
  const bodies = Object.fromEntries(pulls.map((p) => [p.number, p.body ?? '']));
  console.log(`PRS ${prs.length}: ${prs.map((n) => `#${n}`).join(' ')}`);
  console.log(`COMMITS_WITHOUT_PR ${noPr.length}: ${noPr.join(' ') || 'none'}`);
  const ov = overlaps(attributeFiles(commits, pulls));
  console.log(`OVERLAPS ${ov.length}`);
  for (const o of ov) console.log(`  ${o.file}: ${o.prs.map((n) => `#${n}`).join(' ')}`);
  const un = unreviewed(prs, bodies);
  console.log(`UNREVIEWED ${un.length}: ${un.map((n) => `#${n}`).join(' ') || 'none'}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
