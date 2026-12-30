// scripts/ops/staging-test-tools.sh: planting a job fault on the test site, and the release hold that refuses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('../ops/staging-test-tools.sh', import.meta.url));

function deployRoot(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'test-tools-'));
  if (extra.ROW_TOOL) {
    extra.ROW_TOOL = join(root, 'row-tool.mjs');
    writeFileSync(extra.ROW_TOOL, "console.log('{}')");
  }
  const run = (...args) => {
    const r = spawnSync('bash', [tool, ...args], { encoding: 'utf8', env: { ...process.env, ROOT: root, ...extra } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  return { root, run, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('a planted fault is listed, only for a known job, under the test site only', () => {
  const { root, run, done } = deployRoot();
  for (const args of [['fault', 'skip', '../../x'], ['fault', 'skip', ''], ['fault', 'break', 'opening']]) {
    assert.equal(run(...args).code, 1, args.join(' '));
  }
  assert.equal(run('fault', 'fail', 'opening').code, 0);
  assert.match(run('status').out, /FAULT: opening fail \d+/);
  assert.ok(existsSync(join(root, 'shared/test-faults/staging/opening')));
  assert.ok(!existsSync(join(root, 'shared/test-faults/prod')));
  assert.equal(run('fault', 'clear').code, 0);
  assert.match(run('status').out, /FAULT: none waiting/);
  done();
});

test('a release hold removes waiting faults and refuses new ones until lifted', () => {
  const { run, done } = deployRoot();
  run('fault', 'skip', 'data');
  assert.match(run('hold', 'release 9 proof').out, /FAULT: none waiting/);
  const refused = run('fault', 'skip', 'opening');
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /REFUSED: a release holds the test site: release 9 proof/);
  assert.equal(run('lift').code, 0);
  assert.equal(run('fault', 'skip', 'opening').code, 0);
  done();
});

test('a replay is planted for the live job only, once, with an end time, and never while the site is held', () => {
  const { root, run, done } = deployRoot({ ROW_TOOL: 'stub' });
  assert.match(run('replay', 'postponed-7794', 'x-ltd').out, /no replay support yet/);
  mkdirSync(join(root, 'current-staging/scripts/ops'), { recursive: true });
  writeFileSync(join(root, 'current-staging/scripts/ops/job-replay-exchange.mjs'), '');
  assert.match(run('replay', 'postponed-7794', '../x').out, /bad IPO slug/);
  assert.equal(run('replay', 'postponed-7794', 'x-ltd').code, 0);
  assert.match(readFileSync(join(root, 'shared/test-faults/staging/live'), 'utf8'), /^replay \d{10}\n$/);
  assert.match(run('replay', 'withdrawn-7799', 'x-ltd').out, /already waiting/);
  run('hold', 'release 10');
  assert.match(run('replay', 'postponed-7794', 'x-ltd').out, /a release holds the test site/);
  done();
});
