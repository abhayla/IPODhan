// T-518 round 2 review, MAJOR 3: the fixture-provenance baseline must be
// shrink-only like config/write-ratchet-baseline.json — same
// diffAgainstBaseline() model: a NEW failing file not already listed FAILs,
// and a STALE entry (listed but no longer failing) ALSO FAILs, forcing the
// shrink to be committed via --update rather than silently rotting forever
// (this is what stops a stale entry becoming cover for a bad file re-added
// at the same path — check-write-ratchet.mjs's own header explains the
// same risk). Imports the real exported diffAgainstBaseline() from the CLI
// script, so weakening it turns this red before the gate can silently stop
// enforcing the shrink-only rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diffAgainstBaseline, checkSkipList, writeBaseline } from '../ci/require-fixture-provenance.mjs';

test('dropping a baseline entry (the fixture was fixed) is a clean diff', () => {
  const result = diffAgainstBaseline(['a.html'], ['a.html', 'b.html']);
  assert.deepEqual(result.newFiles, []);
  assert.deepEqual(result.staleFiles, ['b.html']);
});

test('a NEW failing file not in the baseline is reported as newFiles (FAIL)', () => {
  const result = diffAgainstBaseline(['a.html', 'c.html'], ['a.html']);
  assert.deepEqual(result.newFiles, ['c.html']);
  assert.deepEqual(result.staleFiles, []);
});

test('a baseline entry that no longer fails is STALE (FAIL) — the shrink must be committed, not left invisible', () => {
  const result = diffAgainstBaseline(['a.html'], ['a.html', 'z.html']);
  assert.deepEqual(result.staleFiles, ['z.html']);
});

test('exact match (found set === baseline set) is clean on both sides', () => {
  const result = diffAgainstBaseline(['a.html', 'b.html'], ['b.html', 'a.html']);
  assert.deepEqual(result.newFiles, []);
  assert.deepEqual(result.staleFiles, []);
});

test('a hand-added baseline entry for a file that currently is NOT failing is caught as stale on the very next run', () => {
  // Simulates someone hand-editing the baseline JSON to grandfather a file
  // that already has valid provenance (round 2 review MAJOR 3 concern) —
  // the next plain run treats it as staleFiles and FAILs until removed.
  const currentlyFailing = ['a.html'];
  const handEditedBaseline = ['a.html', 'already-fixed.html'];
  const result = diffAgainstBaseline(currentlyFailing, handEditedBaseline);
  assert.deepEqual(result.staleFiles, ['already-fixed.html']);
});

// Round 3 review, MAJOR 1: pageType:true (or the narrow filename-check skip)
// growing silently is exactly the same class of hole the file-list ratchet
// above closes -- these lock WHICH fixtures skip the check.
test('checkSkipList: the same names pass, in any order', () => {
  assert.equal(checkSkipList(['a', 'b'], ['b', 'a']).ok, true);
});

test('checkSkipList: a new skipped fixture FAILs, named', () => {
  const result = checkSkipList(['a'], ['a', 'b']);
  assert.equal(result.ok, false);
  assert.deepEqual(result.added, ['b']);
});

test('checkSkipList: swapping one skipped fixture for another FAILs (a count would pass it)', () => {
  const result = checkSkipList(['a'], ['b']);
  assert.deepEqual(result.added, ['b']);
  assert.deepEqual(result.stale, ['a']);
});

test('checkSkipList: a recorded name that no longer skips is STALE and FAILs', () => {
  const result = checkSkipList(['a', 'z'], ['a']);
  assert.equal(result.ok, false);
  assert.deepEqual(result.stale, ['z']);
});

// The 23 Dec break (PRs 2031 and 2036): each raised a stored count 149 -> 150,
// git merged the identical lines cleanly, and main counted 151. With names, the
// same two branches merge to a file that records both fixtures.
test('two branches that each add a skipped fixture merge to a baseline that holds both', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skip-merge-'));
  try {
    const render = (name, skips) => {
      const path = join(dir, name);
      writeBaseline(path, [], skips, []);
      return path;
    };
    const base = ['fx/c.html', 'fx/m.html', 'fx/t.html'];
    const basePath = render('base.json', base);
    const ours = render('ours.json', [...base, 'fx/e.html']);
    const theirs = render('theirs.json', [...base, 'fx/q.html']);
    const merged = spawnSync('git', ['merge-file', '-p', ours, basePath, theirs], { encoding: 'utf8' });
    assert.equal(merged.status, 0, merged.stdout);
    const result = checkSkipList(JSON.parse(merged.stdout).identitySkipped, [...base, 'fx/e.html', 'fx/q.html']);
    assert.equal(result.ok, true, JSON.stringify(result));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the committed baseline stores no number that two branches could both change', () => {
  const committed = JSON.parse(readFileSync(new URL('../../config/fixture-provenance-baseline.json', import.meta.url), 'utf8'));
  const numbers = Object.entries(committed).filter(([, v]) => typeof v === 'number');
  assert.deepEqual(numbers, []);
});
