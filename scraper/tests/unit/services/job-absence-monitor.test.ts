import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { describe, it, expect, vi } from 'vitest';

const sends: Array<{ title: string; body: string; dedupeKey: string }> = [];
vi.mock('@ipodhan/shared', () => ({ getRedisClient: () => ({}), db: {} }));

import {
  findMissedRuns,
  isJobEnabled,
  JOB_REPEAT_SLOTS,
  JOB_TIMETABLE,
  type JobAbsenceInput,
  type JobRunRow,
  type TimedJob,
} from '../../../src/services/job-absence-monitor.js';
import {
  alertJobFailure,
  jobFailureDigestLines,
  missedToFailure,
  type JobFailureDeps,
} from '../../../src/services/job-failure-alerts.js';

/** An IST wall-clock time as an instant. 29 Dec 2026 is a Tuesday. */
const ist = (day: string, time: string): Date => new Date(`${day}T${time}:00+05:30`);
const run = (job: string, startedAt: Date, over: Partial<JobRunRow> = {}): JobRunRow => ({
  job,
  startedAt,
  status: 'ok',
  reason: null,
  durationMs: 20_000,
  trigger: 'schedule',
  ...over,
});

/** Every job on time from 20 Dec up to `until`, except those in `stopped` (stopped from that instant). */
function healthy(until: Date, stopped: Partial<Record<TimedJob | 'withdrawal', Date>> = {}): JobRunRow[] {
  const rows: JobRunRow[] = [];
  for (let day = Date.parse('2026-12-20T00:00:00+05:30'); day <= until.getTime(); day += 86_400_000) {
    const jobs: Array<[TimedJob | 'withdrawal', number[]]> = [
      ...(Object.entries(JOB_TIMETABLE.prod) as Array<[TimedJob, number[]]>),
      ['withdrawal', [30]],
    ];
    for (const [job, minutes] of jobs) {
      for (const minute of minutes) {
        const t = new Date(day + minute * 60_000 + 3000);
        if (t <= until && !(stopped[job] && t >= stopped[job]!)) rows.push(run(job, t));
      }
    }
  }
  return rows;
}

const input = (now: Date, runs: JobRunRow[], over: Partial<JobAbsenceInput> = {}): JobAbsenceInput => ({
  now,
  env: 'prod',
  runs,
  recordStart: ist('2026-12-20', '00:00'),
  isEnabled: () => true,
  isHoliday: async (d) => d === '2026-12-25',
  ...over,
});
const missedJobs = async (i: JobAbsenceInput) => (await findMissedRuns(i)).map((m) => m.job);

describe('a job that never started (requirement 1.15)', () => {
  it('says nothing while every job runs on time', async () => {
    const now = ist('2026-12-29', '11:07');
    expect(await missedJobs(input(now, healthy(now)))).toEqual([]);
  });

  it.each([
    ['data', '10:00', '10:36', '10:30'],
    ['live', '10:05', '10:40', '10:35'],
    ['price', '10:14', '10:36', '10:29'],
  ])('%s: a slot with no run is a miss once its next slot has passed', async (job, stop, check, next) => {
    const now = ist('2026-12-29', check);
    const missed = await findMissedRuns(input(now, healthy(now, { [job]: ist('2026-12-29', stop) })));
    expect(missed).toEqual([{ job, dueAt: ist('2026-12-29', stop), at: ist('2026-12-29', next) }]);
  });

  it('a slot whose next slot has not passed is not judged yet', async () => {
    const now = ist('2026-12-29', '10:25');
    expect(await missedJobs(input(now, healthy(now, { data: ist('2026-12-29', '10:00') })))).toEqual([]);
  });

  it('opening-day check not run is noticed at the next day 09:45', async () => {
    const stopped = { opening: ist('2026-12-29', '09:00') };
    const before = ist('2026-12-30', '09:40');
    expect(await missedJobs(input(before, healthy(before, stopped)))).toEqual([]);
    const after = ist('2026-12-30', '09:50');
    expect(await missedJobs(input(after, healthy(after, stopped)))).toEqual(['opening']);
  });

  it('opening-day repeat wakes (requirement 1.7) not needed, or the only one that ran, are not a miss', async () => {
    const now = ist('2026-12-30', '14:07');
    const rows = healthy(now).filter((r) => r.job !== 'opening');
    const first = ['2026-12-29', '2026-12-30'].map((d) => run('opening', ist(d, '09:45')));
    expect(await missedJobs(input(now, [...rows, ...first]))).toEqual([]);
    const lastRepeatOnly = ['2026-12-29', '2026-12-30'].map((d) => run('opening', ist(d, '13:52')));
    expect(await missedJobs(input(now, [...rows, ...lastRepeatOnly]))).toEqual([]);
  });

  it('an opening day whose every wake found the lock held is one miss', async () => {
    const now = ist('2026-12-30', '10:00');
    const rows = healthy(now, { opening: ist('2026-12-29', '09:00') });
    const held = JOB_REPEAT_SLOTS.prod.opening!.map((m) =>
      run('opening', new Date(ist('2026-12-29', '00:00').getTime() + m * 60_000), {
        status: 'skipped',
        reason: 'previous cycle still holds scraper:cycle',
      })
    );
    expect(await missedJobs(input(now, [...rows, ...held]))).toEqual(['opening']);
  });

  it.each(['opening', 'closed'] as const)('%s lost on one day stays a miss although the next day runs as usual', async (job) => {
    const lost = job === 'opening' ? '2026-12-29' : '2026-12-28';
    const now = ist('2026-12-30', job === 'opening' ? '10:00' : '09:00');
    const rows = healthy(now).filter((r) => !(r.job === job && r.startedAt >= ist(lost, '00:00') && r.startedAt < ist(lost, '23:59')));
    expect(await missedJobs(input(now, rows))).toEqual([job]);
  });

  it('a deploy across two live slots is silent, and a job still dead after it is not', async () => {
    const now = ist('2026-12-29', '10:38');
    const stopped = { live: ist('2026-12-29', '10:05'), data: ist('2026-12-29', '10:30') };
    const deploy = run('data', ist('2026-12-29', '10:37'), { trigger: 'deploy' });
    expect(await missedJobs(input(now, [...healthy(now, stopped), deploy]))).toEqual([]);
    const later = ist('2026-12-29', '11:40');
    expect(await missedJobs(input(later, [...healthy(later, { live: ist('2026-12-29', '10:05') }), deploy]))).toEqual(['live']);
  });

  it('closed IPO job not run at night is noticed at the next 22:00, and a run made up in the morning is silent', async () => {
    const stopped = { closed: ist('2026-12-28', '21:00') };
    const now = ist('2026-12-29', '22:07');
    expect(await missedJobs(input(now, healthy(now, stopped)))).toEqual(['closed']);
    const madeUp = [...healthy(now, stopped), run('closed', ist('2026-12-29', '00:40'))];
    expect(await missedJobs(input(now, madeUp))).toEqual([]);
  });

  it('closed wakes that only found the lock held did not run it; "already ran tonight" did', async () => {
    const now = ist('2026-12-29', '22:07');
    const stopped = { closed: ist('2026-12-28', '21:00') };
    const held = run('closed', ist('2026-12-28', '22:10'), { status: 'skipped', reason: 'heavy lock held' });
    expect(await missedJobs(input(now, [...healthy(now, stopped), held]))).toEqual(['closed']);
    const ran = { ...held, reason: 'already ran tonight' };
    expect(await missedJobs(input(now, [...healthy(now, stopped), ran]))).toEqual([]);
  });

  it('a late start before the next slot is silent', async () => {
    const now = ist('2026-12-29', '10:36');
    const rows = [...healthy(now, { data: ist('2026-12-29', '10:00') }), run('data', ist('2026-12-29', '10:24'))];
    expect(await missedJobs(input(now, rows))).toEqual([]);
  });

  it('a restart over one slot followed by the next run is silent', async () => {
    const now = ist('2026-12-29', '10:36');
    const rows = healthy(now).filter((r) => !(r.job === 'data' && r.startedAt >= ist('2026-12-29', '10:00') && r.startedAt < ist('2026-12-29', '10:30')));
    expect(await missedJobs(input(now, rows))).toEqual([]);
  });

  it('a data slot taken by a run still holding the heavy lock is silent', async () => {
    const now = ist('2026-12-29', '15:36');
    const long = run('closed', ist('2026-12-29', '14:40'), { status: 'running', durationMs: 0 });
    expect(await missedJobs(input(now, [...healthy(now, { data: ist('2026-12-29', '15:00') }), long]))).toEqual([]);
  });

  it('a once-a-day slot lost to a held lock is still a miss', async () => {
    const now = ist('2026-12-30', '09:50');
    const long = run('data', ist('2026-12-29', '09:30'), { durationMs: 40 * 60_000 });
    expect(await missedJobs(input(now, [...healthy(now, { opening: ist('2026-12-29', '09:00') }), long]))).toEqual(['opening']);
  });

  it('no opening-day or price alert on a holiday or weekend', async () => {
    for (const [day, time] of [['2026-12-25', '23:00'], ['2026-12-27', '23:00']]) {
      const now = ist(day, time);
      const from = ist(day, '00:00');
      expect(await missedJobs(input(now, healthy(now, { opening: from, price: from })))).toEqual([]);
    }
  });

  it('data and live are still expected on a holiday', async () => {
    const now = ist('2026-12-25', '10:45');
    expect(await missedJobs(input(now, healthy(now, { data: ist('2026-12-25', '10:00') })))).toEqual(['data']);
  });

  it('withdrawn IPO check: nothing for two days is a miss, one day is not', async () => {
    const now = ist('2026-12-29', '11:07');
    expect(await missedJobs(input(now, healthy(now, { withdrawal: ist('2026-12-29', '00:00') })))).toEqual([]);
    expect(await missedJobs(input(now, healthy(now, { withdrawal: ist('2026-12-27', '00:00') })))).toEqual(['withdrawal']);
  });

  it('switched-off jobs and an unknown server slot raise nothing', async () => {
    const now = ist('2026-12-29', '22:07');
    const rows = healthy(now, { closed: ist('2026-12-28', '21:00') });
    expect(await missedJobs(input(now, rows, { isEnabled: (j) => j !== 'closed' }))).toEqual([]);
    expect(await missedJobs(input(now, [], { env: 'unknown-env' }))).toEqual([]);
    expect(isJobEnabled('live', { DEPLOY_SCRAPER_LIVE_JOB: '0' })).toBe(false);
    expect(isJobEnabled('live', {})).toBe(true);
  });

  it('first day after a release: slots before the first job record are never judged', async () => {
    const now = ist('2026-12-29', '11:07');
    const rows = healthy(now).filter((r) => r.startedAt >= ist('2026-12-29', '10:00'));
    expect(await missedJobs(input(now, rows, { recordStart: ist('2026-12-29', '10:00') }))).toEqual([]);
    expect(await missedJobs(input(now, [], { recordStart: null }))).toEqual([]);
  });
});

describe('the timetable is the one deploy-linux.sh installs', () => {
  const script = readFileSync(new URL('../../../../scripts/deploy-linux.sh', import.meta.url), 'utf8');
  const field = (spec: string, max: number): number[] =>
    spec === '*'
      ? Array.from({ length: max }, (_, i) => i)
      : spec.split(',').flatMap((part) => {
          if (part.startsWith('*/')) return Array.from({ length: max / Number(part.slice(2)) }, (_, i) => i * Number(part.slice(2)));
          const [a, b = a] = part.split('-').map(Number);
          return Array.from({ length: b - a + 1 }, (_, i) => a + i);
        });
  const minutes = (cron: string): number[] => {
    const [m, h] = cron.split(' ');
    return field(h, 24).flatMap((hour) => field(m, 60).map((min) => hour * 60 + min)).sort((x, y) => x - y);
  };
  /** The `prod` and `staging` defaults of one `X='...'; else X='...'` line. */
  const crons = (name: string): [string, string] => {
    const match = new RegExp(`then ${name}='([^']+)'; else ${name}='([^']+)'`).exec(script)!;
    return [match[1], match[2]];
  };
  const inWindow = (m: number) => m >= 9 * 60 + 15 && m <= 15 * 60 + 30;

  it('data', () => {
    const found = [...script.matchAll(/SCRAPER_CRON="\$\{SCRAPER_CRON_OVERRIDE:-([^}]+)\}"/g)].map((m) => m[1]);
    expect(found.map(minutes)).toEqual([JOB_TIMETABLE.prod.data, JOB_TIMETABLE.staging.data]);
  });

  it('live', () => {
    const [prod, staging] = crons('live_cron');
    expect(minutes(prod)).toEqual(JOB_TIMETABLE.prod.live);
    expect(minutes(staging)).toEqual(JOB_TIMETABLE.staging.live);
  });

  it('opening: the first wake is the due slot, every later wake is a repeat of it', () => {
    const first = crons('opening_cron');
    const repeat = crons('opening_repeat_cron');
    (['prod', 'staging'] as const).forEach((env, i) => {
      const installed = [...minutes(first[i]), ...minutes(repeat[i])];
      expect(installed).toEqual([...JOB_TIMETABLE[env].opening, ...JOB_REPEAT_SLOTS[env].opening!]);
    });
  });

  it('closed wakes include the 22:00 hour it is judged on', () => {
    for (const cron of crons('closed_cron')) expect(minutes(cron).some((m) => m >= 22 * 60 && m < 23 * 60)).toBe(true);
  });

  it('price', () => {
    const [prod, staging] = crons('price_cron');
    const [prodClose, stagingClose] = crons('price_close_cron');
    const expected = (a: string, b: string) => [...minutes(a), ...minutes(b)].filter(inWindow);
    expect(expected(prod, prodClose)).toEqual(JOB_TIMETABLE.prod.price);
    expect(expected(staging, stagingClose)).toEqual(JOB_TIMETABLE.staging.price);
  });
});

describe('a job switched off at deploy', () => {
  const script = readFileSync(new URL('../../../../scripts/deploy-linux.sh', import.meta.url), 'utf8');
  const install = /^install_scraper_cron\(\) \{$[\s\S]*?^\}$/m.exec(script)![0];
  const dryRun = (env: Record<string, string>) =>
    execFileSync('bash', ['-c', `set -eu; log(){ echo "$*"; }; SLOT=prod; DRY_RUN=1; CURRENT_LINK=/srv/current
SCRAPER_CRON='*/30 * * * *'; SCRAPER_CRON_MARKER=m; SCRAPER_WAKE_LOG=/tmp/w.log
${install}
install_scraper_cron`], { env: { PATH: process.env.PATH!, ...env }, encoding: 'utf8' });

  it('every cron line tells the running scraper, so its missed-job check stays quiet for that job', () => {
    const lines = dryRun({ DEPLOY_SCRAPER_LIVE_JOB: '0' }).split('\n').filter((l) => l.includes('would install'));
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) expect(line).toContain('SCRAPER_WAKE_TRIGGER=schedule DEPLOY_SCRAPER_LIVE_JOB=0 /srv/current/');
    expect(dryRun({})).toContain('SCRAPER_WAKE_TRIGGER=schedule /srv/current/');
  });
});

describe('it goes out on the job-failure alert route', () => {
  const claimed = new Set<string>();
  const missed = (job: string, due: string, at: string) =>
    missedToFailure({ job, dueAt: ist('2026-12-29', due), at: ist('2026-12-29', at) });
  const deps: JobFailureDeps = {
    env: 'staging',
    isClaimed: async (k) => claimed.has(k),
    claim: async (k) => void claimed.add(k),
    send: (async (_s: string, title: string, opts: { body: string; dedupeKey: string }) => {
      sends.push({ title, ...opts });
      return { sent: true };
    }) as never,
    hasCurrentIpos: async () => true,
    loadFailures: async () => [missed('closed', '00:00', '00:30')],
  };

  it('two misses on one day give one alert', async () => {
    expect(await alertJobFailure(missed('data', '10:00', '10:30'), deps)).toBe('sent');
    expect(await alertJobFailure(missed('data', '10:30', '11:00'), deps)).toBe('already-sent');
    expect(sends).toHaveLength(1);
    expect(sends[0].title).toBe('[staging] Data job did not start');
    expect(sends[0].body).toContain('was due on 29 Dec 2026, 10:00 IST and had not run by 29 Dec 2026, 10:30 IST.');
  });

  it('a closed job miss is a digest line that says it did not start', async () => {
    expect(await alertJobFailure(missed('closed', '00:00', '00:30'), deps)).toBe('digest');
    expect(await jobFailureDigestLines(ist('2026-12-28', '09:00'), deps)).toEqual([
      '- Closed IPO job did not start: due on 29 Dec 2026, 00:00 IST, no run by 29 Dec 2026, 00:30 IST',
    ]);
  });
});
