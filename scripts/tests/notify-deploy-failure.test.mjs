// A failed or cancelled deploy must reach the Notifier with the settings the server really has
// (row E-deploy-failure-not-sent). Runs the workflow's own report steps against a local stub.
// Run: node --test scripts/tests/notify-deploy-failure.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/deploy-linux.yml'), 'utf8').replace(/\r/g, '');

function reportStep(name, outcome) {
  const lines = WORKFLOW.split('\n');
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.ok(start >= 0, `step "${name}" not found`);
  const run = lines.findIndex((l, i) => i > start && l.trim() === 'run: |');
  const body = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  const values = {
    'job.status': outcome,
    'needs.decide.outputs.slot': 'staging',
    'steps.slot.outputs.slot || inputs.slot': 'staging',
    "inputs.ref != '' && inputs.ref || github.sha": 'abc123',
    'github.server_url': 'https://github.test',
    'github.repository': 'o/r',
    'github.run_id': '4242',
  };
  return body.join('\n').replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, expr) => {
    assert.ok(expr in values, `unknown expression ${expr}`);
    return values[expr];
  });
}

async function run(script, { envFile, status = 202, log } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'notify-deploy-'));
  const posts = [];
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      posts.push({ url: req.url, key: req.headers['x-api-key'], body: JSON.parse(data) });
      res.writeHead(status).end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const notifierEnv = join(dir, 'notifier.env');
  if (envFile !== null) writeFileSync(notifierEnv, envFile ?? 'NOTIFIER_KEY_IPODHAN=test-key\n');
  const logFile = '/tmp/ipodhan-deploy-4242.log';
  if (log !== undefined) writeFileSync(logFile, log);
  // Only what a self-hosted runner has: no NOTIFIER_URL, no NOTIFIER_KEY.
  const child = spawn('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      NOTIFIER_ENV: notifierEnv,
      DEPLOY_GLOBAL_ENV: join(dir, 'none.env'),
      DEPLOY_NOTIFIER_URL: `http://127.0.0.1:${server.address().port}/notify`,
      DEPLOY_STATUS_FILE: join(dir, 'status.json'),
    },
  });
  let out = '';
  child.stdout.on('data', (c) => (out += c));
  child.stderr.on('data', (c) => (out += c));
  const code = await new Promise((r) => child.on('close', r));
  server.close();
  rmSync(dir, { recursive: true, force: true });
  if (log !== undefined) rmSync(logFile, { force: true });
  return { code, out, posts };
}

const STEPS = [
  ['Report owner on deploy failure or cancellation', 'deploy-linux', 'deploy-linux-4242'],
  ['Report owner on decide failure or cancellation', 'deploy-linux decide', 'deploy-linux-decide-4242'],
];

for (const [name, prefix, dedupeKey] of STEPS) {
  for (const [outcome, word] of [['failure', 'FAILED'], ['cancelled', 'CANCELLED']]) {
    test(`${name}: a ${outcome} is sent with the server's notifier key`, async () => {
      const r = await run(reportStep(name, outcome));
      assert.equal(r.code, 0, r.out);
      assert.equal(r.posts.length, 1, r.out);
      assert.equal(r.posts[0].url, '/notify');
      assert.equal(r.posts[0].key, 'test-key');
      const b = r.posts[0].body;
      assert.equal(b.project, 'ipodhan');
      assert.equal(b.severity, 'P1');
      assert.equal(b.type, 'deploy-failure');
      assert.equal(b.title, `${prefix} ${word} abc123 staging`);
      assert.equal(b.dedupeKey, dedupeKey);
      assert.match(b.body, /^Run: https:\/\/github\.test\/o\/r\/actions\/runs\/4242\n/);
      assert.doesNotMatch(r.out, /test-key/);
    });
  }
}

const DEPLOY_STEP = STEPS[0][0];

test('no key anywhere: nothing is sent, the step says so as an annotation and still passes', async () => {
  const r = await run(reportStep(DEPLOY_STEP, 'failure'), { envFile: null });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.posts.length, 0);
  assert.match(r.out, /::warning::.*NOTIFIER_KEY_IPODHAN/);
});

test('a refusal from the Notifier is shown as an annotation with its status', async () => {
  const r = await run(reportStep(DEPLOY_STEP, 'failure'), { status: 401 });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /::warning::.*401/);
});

test('a very long last log line still sends the alert', async () => {
  const r = await run(reportStep(DEPLOY_STEP, 'failure'), { log: `${'x'.repeat(200000)}\n` });
  assert.equal(r.code, 0, r.out.slice(0, 500));
  assert.equal(r.posts.length, 1, r.out.slice(0, 500));
  assert.ok(r.posts[0].body.body.length < 2000);
});

test('an env file line that fails to load neither stops the alert nor prints part of a secret', async () => {
  const envFile = 'OTHER=ab$zzz9secret\nSPACED=one two9secret\nNOTIFIER_KEY_IPODHAN=test-key\n';
  const r = await run(reportStep(DEPLOY_STEP, 'failure'), { envFile });
  assert.equal(r.posts.length, 1, r.out);
  assert.doesNotMatch(r.out, /zzz9|9secret/);
});

test('a key file with Windows line endings still sends the exact key', async () => {
  const r = await run(reportStep(DEPLOY_STEP, 'failure'), { envFile: 'NOTIFIER_KEY_IPODHAN=test-key\r\n' });
  assert.equal(r.posts.length, 1, r.out);
  assert.equal(r.posts[0].key, 'test-key');
});
