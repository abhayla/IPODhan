// The "fail" job fault (row E-full-day-test-tools): loaded with `node --import` into ONE scraper run on the TEST site.
// Every connection to an outside host is refused, so the job fails the way it does when its sources are down, and
// records that itself. The database, Redis, this box and the Notifier stay reachable, so the failure is recorded and
// its alert can be sent. Fetches made by a browser or a python child process are not covered.
import net from 'node:net';

const LOOPBACK = /^(localhost|127\.|::1$|0\.0\.0\.0$)/;

export function hostOf(value) {
  if (!value) return null;
  try {
    return new URL(value).hostname.replace(/^\[|\]$/g, '') || null;
  } catch {
    return null;
  }
}

export function isAllowed(host, env) {
  if (!host || LOOPBACK.test(host)) return true;
  return [hostOf(env.DATABASE_URL), env.DATABASE_HOST, hostOf(env.REDIS_URL), env.REDIS_HOST, hostOf(env.NOTIFIER_URL)].includes(host);
}

/** The destination of a Socket.connect call; null for a unix socket or an unknown shape. */
export function destinationOf(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === 'object') return first.path ? null : (first.host ?? 'localhost');
  if (typeof first === 'number') return typeof args[1] === 'string' ? args[1] : 'localhost';
  return null;
}

export function install(env = process.env) {
  if (env.DEPLOY_SLOT !== 'staging') return false;
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function testFaultConnect(...args) {
    // env is read at connect time: the scraper loads its .env after this module.
    const host = destinationOf(args);
    if (isAllowed(host, env)) return connect.apply(this, args);
    console.error(`TEST FAULT: connection to ${host} refused (planted "fail" request on the test site)`);
    process.nextTick(() => this.destroy(Object.assign(new Error(`TEST FAULT: connection to ${host} refused`), { code: 'ECONNREFUSED' })));
    return this;
  };
  return true;
}

install();
