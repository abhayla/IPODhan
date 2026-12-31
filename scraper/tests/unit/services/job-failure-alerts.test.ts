import { describe, it, expect, vi, beforeEach } from 'vitest';

const sends: Array<{ severity: string; title: string; body: string; dedupeKey: string }> = [];
const claimed = new Set<string>();
let notifierUp = true;
let currentIpos = 1;

vi.mock('@ipodhan/shared', () => ({
  getRedisClient: () => ({
    exists: async (k: string) => (claimed.has(k) ? 1 : 0),
    set: async (k: string) => void claimed.add(k),
  }),
  db: {
    insert: () => ({ values: () => ({ returning: async () => [{ id: 'row-1' }], then: (ok: any) => ok() }) }),
    update: () => ({ set: () => ({ where: async () => {} }) }),
    execute: async () => ({ rows: [{ n: currentIpos }] }),
  },
}));
vi.mock('../../../src/services/owner-notify.js', () => ({
  sendOwnerAlert: async (severity: string, title: string, opts: any) => {
    if (!notifierUp) return { sent: false, reason: 'HTTP 503' };
    sends.push({ severity, title, ...opts });
    return { sent: true };
  },
}));

import { startJobRun, endJobRun, noteJobFailure } from '../../../src/services/job-run-record.js';
import {
  alertJobFailure,
  sweepFailedJobs,
  jobFailureDigestLines,
  failureFromRow,
  type JobFailureDeps,
  type JobFailure,
} from '../../../src/services/job-failure-alerts.js';
import { runAdminDigest } from '../../../src/services/admin-alerts.js';
import { holdingCheckStepResult } from '../../../src/services/promoter-holding-check.js';

const AT = new Date('2026-12-29T02:30:00Z'); // 08:00 IST
const failure = (job: string, over: Partial<JobFailure> = {}): JobFailure => ({ job, at: AT, reason: 'exit code 1', ...over });

function deps(failures: JobFailure[] = [], over: Partial<JobFailureDeps> = {}): JobFailureDeps {
  return {
    env: 'staging',
    now: new Date('2026-12-29T03:30:00Z'),
    isClaimed: async (k) => claimed.has(k),
    claim: async (k) => void claimed.add(k),
    send: fakeSend as never,
    hasCurrentIpos: async () => currentIpos > 0,
    loadFailures: async (since) => failures.filter((f) => f.at >= since),
    ...over,
  };
}
const fakeSend = async (severity: string, title: string, opts: any) => {
  if (!notifierUp) return { sent: false, reason: 'HTTP 503' };
  sends.push({ severity, title, ...opts });
  return { sent: true };
};

beforeEach(() => {
  sends.length = 0;
  claimed.clear();
  notifierUp = true;
  currentIpos = 1;
});

describe('job failure alerts (requirement 1.14)', () => {
  it('one forced failure of a job run gives exactly one alert; the same failure again is silent', async () => {
    for (let i = 0; i < 3; i++) {
      startJobRun('data');
      noteJobFailure('BSE list could not be read');
      await endJobRun(1);
    }
    expect(sends).toHaveLength(1);
    expect(sends[0].title).toContain('Data job failed');
    expect(sends[0].body).toContain('BSE list could not be read');
    expect(sends[0].body).toMatch(/\d{1,2} \w{3} \d{4}, \d{2}:\d{2} IST/);
  });

  it('a run that ends ok or skipped alerts nobody', async () => {
    startJobRun('data');
    await endJobRun(0);
    expect(sends).toHaveLength(0);
  });

  it('says the job, the IST time and the reason', async () => {
    expect(await alertJobFailure(failure('opening', { reason: 'NSE list not read' }), deps())).toBe('sent');
    expect(sends[0].body).toContain('Opening-day check failed on 29 Dec 2026, 08:00 IST: NSE list not read');
    expect(sends[0].dedupeKey).toBe('job-fail:staging:opening:2026-12-29');
  });

  it.each(['closed', 'price', 'withdrawal'])('%s job works on no open or upcoming IPO: digest, not an alert', async (job) => {
    expect(await alertJobFailure(failure(job), deps())).toBe('digest');
    expect(sends).toHaveLength(0);
    expect(await jobFailureDigestLines(new Date('2026-12-29T00:00:00Z'), deps([failure(job)]))).toHaveLength(1);
  });

  it('with no open or upcoming IPO the failure goes to the digest', async () => {
    currentIpos = 0;
    expect(await alertJobFailure(failure('data'), deps())).toBe('digest');
    expect(sends).toHaveLength(0);
  });

  it('alerts when the IPO count cannot be read', async () => {
    const d = deps([], { hasCurrentIpos: async () => { throw new Error('db down'); } });
    expect(await alertJobFailure(failure('data'), d)).toBe('sent');
  });

  it('Redis down still alerts', async () => {
    const down = async () => { throw new Error('redis down'); };
    expect(await alertJobFailure(failure('data'), deps([], { isClaimed: down, claim: down }))).toBe('sent');
    expect(sends).toHaveLength(1);
  });

  it('a Notifier outage leaves no claim: the next sweep sends it once', async () => {
    notifierUp = false;
    expect(await alertJobFailure(failure('data'), deps())).toBe('unsent');
    notifierUp = true;
    const d = deps([failure('data'), failure('data', { at: new Date('2026-12-29T03:00:00Z') })]);
    await sweepFailedJobs(d);
    await sweepFailedJobs(d);
    expect(sends).toHaveLength(1);
  });

  it('the digest lists each job once with a count and leaves out what was already alerted', async () => {
    await alertJobFailure(failure('data'), deps());
    const lines = await jobFailureDigestLines(
      new Date('2026-12-29T00:00:00Z'),
      deps([failure('data'), failure('closed'), failure('closed', { at: new Date('2026-12-29T03:00:00Z'), reason: 'boom' })])
    );
    expect(lines).toEqual(['- Closed IPO job failed 2 times, last on 29 Dec 2026, 08:30 IST: boom']);
  });

  it('reads a failed row at its end time and a dead run after the 2 hour ceiling', () => {
    const now = new Date('2026-12-29T10:00:00Z');
    const row = (status: string, createdAt: string) => ({ step: 'job:data', status, reason: 'x', durationMs: 60_000, createdAt: new Date(createdAt) });
    expect(failureFromRow(row('failed', '2026-12-29T02:00:00Z'), now)?.at.toISOString()).toBe('2026-12-29T02:01:00.000Z');
    expect(failureFromRow(row('running', '2026-12-29T02:00:00Z'), now)?.reason).toContain('did not finish');
    expect(failureFromRow(row('running', '2026-12-29T09:00:00Z'), now)).toBeNull();
    expect(failureFromRow(row('ok', '2026-12-29T02:00:00Z'), now)).toBeNull();
  });

  it('the 09:00 digest carries the job lines ahead of the IPO lines', async () => {
    await runAdminDigest({
      env: 'staging',
      now: new Date('2026-12-29T03:35:00Z'),
      isClaimed: async () => false,
      claim: async () => {},
      send: fakeSend as never,
      loadQueueCounts: async () => [],
      loadEvents: async () => [],
      loadJobFailureLines: (since) => jobFailureDigestLines(since, deps([failure('closed')])),
    });
    expect(sends[0].title).toContain('1 job(s) failed');
    expect(sends[0].body.startsWith('Jobs that failed:\n- Closed IPO job failed once')).toBe(true);
  });

  it('a run is not failed only because the holding check kept our own value', () => {
    const kept = 'a: PreIssue ours 84.04, second site 83.5; ours kept, our filing proves it';
    expect(holdingCheckStepResult({ checked: 1, failed: [], alarms: [kept] })).toEqual({ success: true });
    expect(holdingCheckStepResult({ checked: 1, failed: ['b: HTTP 503'], alarms: [kept] }).success).toBe(false);
  });
});

describe('2A.4: two price runs in a row failed by a BSE refusal', () => {
  it('raise no same-day alert (listed IPOs only, D215) and make one digest line', async () => {
    const reason = 'BSE refused every price request this run (21 of 21): HTTP 403: Access Denied';
    const runs = [failure('price', { reason }), failure('price', { reason, at: new Date(AT.getTime() + 900_000) })];
    for (const run of runs) expect(await alertJobFailure(run, deps())).toBe('digest');
    expect(sends).toEqual([]);
    const lines = await jobFailureDigestLines(new Date('2026-12-29T00:00:00Z'), deps(runs));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Price after listing job failed 2 times');
    expect(lines[0]).toContain('BSE refused every price request');
  });
});
