import { describe, it, expect } from 'vitest';
import { resolveWebPoolSize, resolveDatabaseSsl, resolveDiscreteDbParams } from '../../../lib/db/index';
import {
  resolveSharedPoolSize,
  resolveDiscreteDbParams as resolveSharedDiscreteDbParams,
} from '../../../../packages/shared/src/db/index';

// T-242 M3 (Linux deploy pipeline) — asserts the pool-cap arithmetic from
// T-241 17-required-keys.md (POOL-SIZE P1) + 19-handoffs-m3.md (H4):
// worst-case total connections across web(instances x pool) + shared +
// calendar MUST stay under the server's 97 usable connections, with a
// safety margin. See the T-242 PR description for the full accounting.
// A36 (14 Dec 2026): the limit that actually bites is the per-ROLE limit of ipodhan_app (50, read from
// pg_roles by db-connection-readings.yml). Prod and staging (web and scraper each) share that one role, so the
// budget below counts BOTH slots. At the old defaults (15 per web instance, 15 shared) it came to 79 and prod
// answered 500 with SQLSTATE 53300 during the 08:10 IST data job.
const USABLE_CONNECTIONS = 97;
const TARGET_CEILING = 90; // contract-mandated ceiling
const ROLE_CONNECTION_LIMIT = 50; // pg_roles.rolconnlimit for ipodhan_app, measured 14 Dec 2026
const ROLE_HEADROOM = 5; // PC-session tunnels, tests, psql
const WEB_INSTANCES_WORST_CASE = 2; // per slot: prod cluster size, staging cluster size
const SLOTS_SHARING_THE_ROLE = 2; // prod + staging
const CALENDAR_POOL_MAX = 2; // scraper/src/jobs/refresh-calendar.ts (unchanged, transient)

describe('pool-cap arithmetic (T-242 M3)', () => {
  it('resolveWebPoolSize defaults to a safe max/min when env is unset', () => {
    const { max, min } = resolveWebPoolSize({} as NodeJS.ProcessEnv);
    expect(max).toBe(6);
    expect(min).toBe(2);
  });

  it('resolveWebPoolSize honors DB_POOL_MAX / DB_POOL_MIN overrides', () => {
    const { max, min } = resolveWebPoolSize({ DB_POOL_MAX: '25', DB_POOL_MIN: '3' } as NodeJS.ProcessEnv);
    expect(max).toBe(25);
    expect(min).toBe(3);
  });

  it('resolveWebPoolSize falls back to defaults on invalid/non-positive values', () => {
    expect(resolveWebPoolSize({ DB_POOL_MAX: '0' } as NodeJS.ProcessEnv).max).toBe(6);
    expect(resolveWebPoolSize({ DB_POOL_MAX: 'nope' } as NodeJS.ProcessEnv).max).toBe(6);
    expect(resolveWebPoolSize({ DB_POOL_MIN: '-1' } as NodeJS.ProcessEnv).min).toBe(2);
  });

  it('resolveDatabaseSsl (web) defaults to off (false) preserving current prod behavior', () => {
    expect(resolveDatabaseSsl({} as NodeJS.ProcessEnv)).toBe(false);
    expect(resolveDatabaseSsl({ DATABASE_SSL: 'off' } as NodeJS.ProcessEnv)).toBe(false);
  });

  it('resolveDatabaseSsl (web) returns a pinned-cert config for DATABASE_SSL=require', () => {
    expect(resolveDatabaseSsl({ DATABASE_SSL: 'require' } as NodeJS.ProcessEnv)).toEqual({
      rejectUnauthorized: false,
    });
  });

  it('resolveSharedPoolSize defaults to a safe max when env is unset', () => {
    expect(resolveSharedPoolSize({} as NodeJS.ProcessEnv).max).toBe(8);
  });

  it('resolveSharedPoolSize honors SHARED_DB_POOL_MAX override', () => {
    expect(resolveSharedPoolSize({ SHARED_DB_POOL_MAX: '30' } as NodeJS.ProcessEnv).max).toBe(30);
  });

  it('worst-case default total of BOTH slots stays under the per-role limit (A36)', () => {
    const webPoolMax = resolveWebPoolSize({} as NodeJS.ProcessEnv).max;
    const sharedPoolMax = resolveSharedPoolSize({} as NodeJS.ProcessEnv).max;

    const webTotal = SLOTS_SHARING_THE_ROLE * WEB_INSTANCES_WORST_CASE * webPoolMax;
    const scraperTotal = SLOTS_SHARING_THE_ROLE * (sharedPoolMax + CALENDAR_POOL_MAX);
    const grandTotal = webTotal + scraperTotal;

    expect(webTotal).toBe(24);
    expect(scraperTotal).toBe(20);
    expect(grandTotal).toBe(44);
    expect(grandTotal).toBeLessThanOrEqual(ROLE_CONNECTION_LIMIT - ROLE_HEADROOM);
    expect(grandTotal).toBeLessThan(TARGET_CEILING);
    expect(grandTotal).toBeLessThan(USABLE_CONNECTIONS);
  });
});

// #640 — DATABASE_HOST + DATABASE_PASSWORD set but DATABASE_NAME/DATABASE_USER
// missing silently defaulted to the PRODUCTION database name ('ipodhan') and
// the superuser ('postgres') in both the web and shared pool builders.
describe('resolveDiscreteDbParams (#640)', () => {
  const base = {
    DATABASE_HOST: 'db.example.internal',
    DATABASE_PASSWORD: 'secret',
  } as unknown as NodeJS.ProcessEnv;

  for (const [label, resolve] of [
    ['web', resolveDiscreteDbParams],
    ['shared', resolveSharedDiscreteDbParams],
  ] as const) {
    it(`${label}: throws naming DATABASE_NAME when it is missing`, () => {
      expect(() => resolve(base)).toThrow(/DATABASE_NAME/);
    });

    it(`${label}: throws naming DATABASE_USER when it is missing`, () => {
      expect(() =>
        resolve({ ...base, DATABASE_NAME: 'ipodhan_staging' } as NodeJS.ProcessEnv)
      ).toThrow(/DATABASE_USER/);
    });

    it(`${label}: returns the params unchanged when everything is set`, () => {
      const params = resolve({
        ...base,
        DATABASE_NAME: 'ipodhan_staging',
        DATABASE_USER: 'ipodhan_app',
        DATABASE_PORT: '5433',
      } as NodeJS.ProcessEnv);
      expect(params).toEqual({
        host: 'db.example.internal',
        port: 5433,
        database: 'ipodhan_staging',
        user: 'ipodhan_app',
        password: 'secret',
      });
    });
  }
});
