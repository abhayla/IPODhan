// The "fail" job fault's network block: outside hosts refused, the database, Redis and the Notifier kept, and inert
// anywhere but the test site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { destinationOf, isAllowed, install } from '../ops/job-fault-block-network.mjs';

const env = { DATABASE_URL: 'postgresql://u:p@db.example:5432/ipodhan_staging', REDIS_URL: 'redis://:pw@cache.example:6379', NOTIFIER_URL: 'http://alerts.example:3300' };

test('only the database, Redis, this box and the Notifier stay reachable', () => {
  for (const host of ['localhost', '127.0.0.1', '::1', 'db.example', 'cache.example', 'alerts.example']) assert.equal(isAllowed(host, env), true, host);
  for (const host of ['www.nseindia.com', 'api.bseindia.com', 'www.chittorgarh.com']) assert.equal(isAllowed(host, env), false, host);
});

test('every Socket.connect shape gives its destination', () => {
  assert.equal(destinationOf([[{ host: 'a.example', port: 443 }, null]]), 'a.example');
  assert.equal(destinationOf([{ path: '/tmp/x.sock' }]), null);
  assert.equal(destinationOf([443, 'b.example']), 'b.example');
  assert.equal(destinationOf([443]), 'localhost');
});

test('without DEPLOY_SLOT=staging nothing is changed', () => {
  assert.equal(install({ DEPLOY_SLOT: 'prod' }), false);
  assert.equal(install({}), false);
});

test('loaded into a process on the test site, an outside request fails with the fault named', () => {
  const script = "fetch('http://outside.invalid/').then(() => console.log('REACHED'), (e) => console.log('FAILED', e.cause?.message))";
  // install-order-ok: the preload imports only node:net, and the inline script only the built-in fetch
  const out = execFileSync(process.execPath, ['--import', new URL('../ops/job-fault-block-network.mjs', import.meta.url).href, '-e', script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, DEPLOY_SLOT: 'staging' },
  });
  assert.match(out, /FAILED TEST FAULT: connection to outside\.invalid refused/);
});
