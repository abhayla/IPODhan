// Runs the real step of scraper-run-now.yml against a fake wake script. Row E-test-site-read-on-demand:
// run 53139216010 ended green although the wake was skipped and no source was read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const yml = readFileSync(new URL('../../.github/workflows/scraper-run-now.yml', import.meta.url), 'utf8');
const step = yml.slice(yml.indexOf('        run: |\n') + '        run: |\n'.length).replace(/^ {10}/gm, '');

const CLEARED = 'echo "On-demand wake: slot stamps cleared, this job runs now"';
const STARTING = 'echo "scraper-wake: wake-starting: job=$1 on_demand=$SCRAPER_ON_DEMAND"';

function runNow(wakeBody, job = 'data') {
  const dir = mkdtempSync(join(tmpdir(), 'run-now-'));
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'scraper/src'), { recursive: true });
  writeFileSync(join(dir, 'scraper/src/index.ts'), "import './scheduler/on-demand-wake.js';\n");
  const wake = join(dir, 'scripts/scraper-wake.sh');
  const log = join(dir, 'wake.log');
  writeFileSync(wake, `#!/bin/sh\n${wakeBody}\n`);
  chmodSync(wake, 0o755);
  writeFileSync(log, '');
  // The waits are shortened; the rest of the step runs as written.
  const script = step.replace('sleep 3', 'sleep 0.05').replace('sleep 10', 'sleep 0.3');
  const r = spawnSync('bash', ['-c', script], { env: { ...process.env, JOB: job, LINK: dir, LOG: log }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, log: readFileSync(log, 'utf8') };
}

test('a wake whose job runs now is green, ran on demand, and its lines reach the slot log', () => {
  const r = runNow(`${STARTING}\n${CLEARED}`);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /RESULT: started and this job runs now/);
  assert.match(r.log, /wake-starting: job=data on_demand=1/);
});

test('a job with no slot stamp is green', () => {
  const r = runNow('echo "On-demand wake: this job has no slot stamp, it runs on every wake already"', 'live');
  assert.equal(r.code, 0, r.out);
});

for (const [name, body, why] of [
  ['skipped on a held lock', 'echo "scraper-wake: wake-skipped: held lock"', /Nothing was started/],
  ['refused off the staging slot', `${STARTING}\necho "On-demand wake REFUSED: only the staging slot runs outside its slots"`, /reads no sources: On-demand wake REFUSED/],
  ['stamps not cleared', `${STARTING}\necho "On-demand wake: clearing the slot stamps failed"`, /reads no sources: clearing the slot stamps failed/],
  ['slot already finished', `${STARTING}\n${CLEARED}\necho "Data job not due at this wake"`, /reads no sources: Data job not due/],
  ['cycle lock held inside the scraper', `${STARTING}\n${CLEARED}\nsleep 0.1\necho "previous cycle still running"`, /reads no sources: previous cycle still running/],
  ['no confirmation', STARTING, /no source read is confirmed/],
  ['only another job wrote to the shared log', 'echo "On-demand wake: slot stamps cleared" >> "$(dirname "$0")/../wake.log"', /no source read is confirmed/],
]) {
  test(`${name}: red and says why, never green for nothing`, () => {
    const r = runNow(body);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, why);
  });
}
