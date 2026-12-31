// Throwaway repositories for the release-next tests.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { pickVersion } from '../release-next.mjs';

export const READER = 'scraper/scripts/read_filing.py';

export function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'next-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  let n = 100;
  const commit = (file, msg, text = `${n}\n`) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
    git('add', file);
    git('commit', '-qm', msg);
    return git('rev-parse', 'HEAD');
  };
  const fix = (file = `web/f${n + 1}.ts`) => {
    n += 1;
    return { n, sha: commit(file, `fix: change ${n} (#${n})`) };
  };
  return { dir, git, commit, fix, base: commit('web/base.ts', 'base') };
}

// Every way a fix gets onto main or off it, in one table. Each fix owns one file, so "the version holds a file main
// no longer holds" is a change shipped that main had taken out. One test file per way on, so the three run side by side.
const WAYS = ['squash', 'merge', 'group'];

function world() {
  const r = repo();
  const pulls = [];
  let n = 500;
  const branch = (name, from) => r.git('checkout', '-qb', name, from);
  const pull = (number, head, body = '') => pulls.push({ number, head: { sha: head }, body, merged_at: 'x', merge_commit_sha: null });
  // Puts `work` (a function that commits) onto main the given way; returns {pr, sha: main's new commit, own: its commit}.
  const land = (way, work) => {
    n += 1;
    const pr = n;
    if (way === 'squash') {
      const own = work(pr, ` (#${pr})`);
      return { pr, sha: own, own };
    }
    branch(`m${pr}`, 'main');
    const own = work(pr, '');
    pull(pr, own);
    if (way === 'group') {
      const group = pr + 1000;
      branch(`g${group}`, 'main');
      r.git('merge', '-q', '--no-ff', '-m', `merge #${pr}`, `m${pr}`);
      pull(group, r.git('rev-parse', 'HEAD'), `Group members: #${pr}`);
      r.git('checkout', '-q', 'main');
      r.git('merge', '-q', '--no-ff', '-m', `Merge pull request #${group} from x/g${group}`, `g${group}`);
    } else {
      r.git('checkout', '-q', 'main');
      r.git('merge', '-q', '--no-ff', '-m', `Merge pull request #${pr} from x/m${pr}`, `m${pr}`);
    }
    return { pr, sha: r.git('rev-parse', 'HEAD'), own };
  };
  const add = (way) => land(way, (pr, tail) => r.commit(`web/p${pr}.ts`, `fix: change ${pr}${tail}`));
  const revert = (way, target) => land(way, (pr, tail) => {
    const merge = r.git('show', '-s', '--format=%P', target).includes(' ');
    r.git('revert', '--no-commit', ...(merge ? ['-m', '1'] : []), target);
    r.git('commit', '-qm', `revert: take it out${tail}\n\nThis reverts commit ${target}.`);
    return r.git('rev-parse', 'HEAD');
  });
  const pickAll = () => pickVersion({ prodSha: r.base, head: r.git('rev-parse', 'HEAD'), pulls, cwd: r.dir });
  const filesAt = (sha) => r.git('ls-tree', '-r', '--name-only', sha).split('\n');
  return { r, add, revert, pickAll, filesAt };
}

export function tableFor(on) {
  for (const off of WAYS) {
    // Put back by reverting the take-out's own commit, or the commit it made on main's line.
    for (const [back, naming] of [[null], ...WAYS.flatMap((w) => [[w, 'own'], ...(off === 'squash' ? [] : [[w, 'sha']])])]) {
      const name = `on by ${on}, out by ${off}${back ? `, put back by ${back} naming its ${naming === 'own' ? 'commit' : 'merge'}` : ''}`;
      test(`table: ${name}`, () => {
        const w = world();
        const first = w.add('squash');
        const bad = w.add(on);
        // Off main right after it (put-back rows: the case of #2529, out by #2533, back by #2534), or 11 fixes later.
        const taken = back ? w.revert(off, bad.sha) : null;
        const later = Array.from({ length: 11 }, () => w.add('squash'));
        const out = taken ?? w.revert(off, bad.sha);
        const returned = back ? w.revert(back, out[naming]) : null;
        const got = w.pickAll();
        assert.equal(got.blocked, null);
        assert.ok(got.fixes.length >= 1 && got.fixes.length <= 10, `${got.fixes.length} fixes`);
        const atHead = w.filesAt('HEAD');
        assert.deepEqual(w.filesAt(got.version).filter((f) => !atHead.includes(f)), [], 'the version ships a change main took out');
        // Without a put-back only the fix before the taken-out change can go; with one, ten fixes beside the pair.
        assert.equal(got.version, back ? later[8].sha : first.sha);
        if (returned) assert.ok(got.waiting.length > 0);
      });
    }
    // Out, back and out again is not worked out, however each step is made.
    for (const [back, again, target] of [...WAYS.map((w) => [w, off, 'returned']), [off, off, 'original']]) {
      test(`table: on by ${on}, out by ${off}, back by ${back}, out by ${again} naming the ${target}: stops`, () => {
        const w = world();
        const bad = w.add(on);
        const out = w.revert(off, bad.sha);
        const returned = w.revert(back, out.sha);
        w.add('squash');
        w.revert(again, target === 'returned' ? returned.sha : bad.sha);
        const got = w.pickAll();
        assert.equal(got.version, null);
        assert.match(got.blocked, /^STOP: .*more than once/);
      });
    }
  }
}
