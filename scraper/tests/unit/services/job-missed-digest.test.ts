/** Requirements 1.14 and 1.15: a missed run is named in the next 09:00 digest, also when later runs were fine. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const store = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  claims: new Set<string>(),
  sends: [] as Array<{ title: string; body: string }>,
}));

vi.mock('@ipodhan/shared', () => ({
  getRedisClient: () => ({
    exists: async (k: string) => (store.claims.has(k) ? 1 : 0),
    set: async (k: string) => void store.claims.add(k),
  }),
  db: {
    // `select({ at })` is the first-record read; `select()` returns the job records.
    select: (shape?: unknown) => ({
      from: () => ({ where: async () => (shape ? [{ at: '2026-12-20 00:00:00' }] : store.rows) }),
    }),
    execute: async () => ({ rows: [{ n: 1 }] }),
  },
}));
vi.mock('../../../src/services/document-cycle-calendar-gate.js', async (original) => ({
  ...(await original<object>()),
  defaultHolidayLookup: { isHoliday: async (d: string) => d === '2026-12-25' },
}));
vi.mock('../../../src/services/owner-notify.js', () => ({
  sendOwnerAlert: async (_s: string, title: string, opts: { body: string }) => {
    store.sends.push({ title, body: opts.body });
    return { sent: true };
  },
}));

import { jobFailureDigestLines, sweepFailedJobs } from '../../../src/services/job-failure-alerts.js';
import { JOB_TIMETABLE, type TimedJob } from '../../../src/services/job-absence-monitor.js';

const ist = (day: string, time: string): Date => new Date(`${day}T${time}:00+05:30`);
const row = (job: string, createdAt: Date) => ({
  step: `job:${job}`, status: 'ok', reason: null, durationMs: 20_000, trigger: 'schedule', createdAt,
});

/** Every prod job on time from 20 Dec to `until`, without the named "job day HH:MM" slots. */
function records(until: Date, lost: string[] = []) {
  const skip = new Set(lost.map((l) => {
    const [job, day, time] = l.split(' ');
    return `${job}@${ist(day, time).getTime()}`;
  }));
  const rows: Array<Record<string, unknown>> = [];
  for (let day = ist('2026-12-20', '00:00').getTime(); day <= until.getTime(); day += 86_400_000) {
    for (const [job, minutes] of Object.entries(JOB_TIMETABLE.prod) as Array<[TimedJob, number[]]>) {
      for (const minute of minutes) {
        const slot = day + minute * 60_000;
        if (slot + 3000 <= until.getTime() && !skip.has(`${job}@${slot}`)) rows.push(row(job, new Date(slot + 3000)));
      }
    }
    // The withdrawal read rides the data job once a day.
    if (day + 1_800_000 <= until.getTime()) rows.push(row('withdrawal', new Date(day + 1_800_000)));
  }
  return rows;
}

/** 29 Dec 2026 is a Tuesday; 25 Dec is a market holiday. */
const LAST_DIGEST = ist('2026-12-29', '09:00');
const NOW = ist('2026-12-30', '09:00');

async function digestAt(now: Date, lost: string[], since = LAST_DIGEST): Promise<string[]> {
  store.rows = records(now, lost);
  vi.setSystemTime(now);
  return jobFailureDigestLines(since);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('DEPLOY_SLOT', 'prod');
  vi.stubEnv('DEPLOY_SCRAPER_PRICE_JOB', '1');
  store.claims.clear();
  store.sends.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('a missed run is named in the next digest though later runs were fine', () => {
  it('one price run missed at 10:59', async () => {
    expect(await digestAt(NOW, ['price 2026-12-29 10:59'])).toEqual([
      '- Price after listing job did not start: due on 29 Dec 2026, 10:59 IST, no run by 29 Dec 2026, 11:14 IST',
    ]);
  });

  it.each(['data 2026-12-29 11:00', 'live 2026-12-29 11:05'])('one miss: %s', async (lost) => {
    const lines = await digestAt(NOW, [lost]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`did not start: due on 29 Dec 2026, ${lost.slice(-5)} IST`);
  });

  it('the slot judged by the very wake that sent the last digest is not lost', async () => {
    const sentAt = new Date(LAST_DIGEST.getTime() + 30_000);
    const lines = await digestAt(NOW, ['data 2026-12-29 08:30'], sentAt);
    expect(lines).toEqual([expect.stringContaining('due on 29 Dec 2026, 08:30 IST')]);
  });

  it('is named once: the digest after that says nothing', async () => {
    const next = ist('2026-12-31', '09:00');
    expect(await digestAt(next, ['price 2026-12-29 10:59'], new Date(NOW.getTime() + 30_000))).toEqual([]);
  });

  it('a slot that became judgeable after the digest fixed its time waits for the next one', async () => {
    store.rows = records(ist('2026-12-30', '09:05'), ['data 2026-12-30 08:30']);
    vi.setSystemTime(ist('2026-12-30', '09:05'));
    expect(await jobFailureDigestLines(LAST_DIGEST, undefined, ist('2026-12-30', '09:01'))).toEqual([]);
    expect(await jobFailureDigestLines(ist('2026-12-30', '09:01'))).toHaveLength(1);
  });

  it('several misses of one job are one line with the count and times', async () => {
    expect(await digestAt(NOW, ['price 2026-12-29 10:59', 'price 2026-12-29 13:29'])).toEqual([
      '- Price after listing job did not start 2 times, due on: 29 Dec 2026, 10:59 IST; 29 Dec 2026, 13:29 IST',
    ]);
  });

  it('a job down for a day stays one short line', async () => {
    const lost = JOB_TIMETABLE.prod.data
      .map((m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`)
      .flatMap((t) => [`data 2026-12-29 ${t}`]);
    const lines = await digestAt(NOW, lost);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/did not start \d+ times/);
    expect(lines[0]).toContain('more, last due on');
    expect(lines[0].length).toBeLessThan(300);
  });

  it('a miss alerted at once is not repeated, and the later ones of that day are still named', async () => {
    const alertAt = ist('2026-12-29', '11:35');
    store.rows = records(alertAt, ['data 2026-12-29 11:00']).filter(
      (r) => !(r.step === 'job:data' && (r.createdAt as Date) >= ist('2026-12-29', '11:00'))
    );
    vi.setSystemTime(alertAt);
    await sweepFailedJobs();
    expect(store.sends.map((s) => s.title)).toEqual(['[prod] Data job did not start']);

    expect(await digestAt(NOW, ['data 2026-12-29 11:00'])).toEqual([]);
    expect(await digestAt(NOW, ['data 2026-12-29 11:00', 'data 2026-12-29 15:00'])).toEqual([
      expect.stringContaining('due on 29 Dec 2026, 15:00 IST'),
    ]);
  });

  it('a run made up before the next slot gives nothing', async () => {
    store.rows = [...records(NOW, ['price 2026-12-29 10:59']), row('price', ist('2026-12-29', '11:08'))];
    vi.setSystemTime(NOW);
    expect(await jobFailureDigestLines(LAST_DIGEST)).toEqual([]);
  });

  it('a holiday, a weekend and a switched-off job give nothing', async () => {
    expect(await digestAt(ist('2026-12-28', '09:00'), [], ist('2026-12-24', '09:00'))).toEqual([]);
    vi.stubEnv('DEPLOY_SCRAPER_PRICE_JOB', '0');
    expect(await digestAt(NOW, ['price 2026-12-29 10:59'])).toEqual([]);
  });
});
