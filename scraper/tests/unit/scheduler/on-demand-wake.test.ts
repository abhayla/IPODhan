// implements: on-demand staging wake (owner 2026-12-13). A wake started by hand clears the slot
// stamps of its own job, on staging only, so every gate answers "due" for one cycle.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { getOnDemandRunStart, setOnDemandRunStart } from '@ipodhan/shared/scheduler/data-job-slots';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { clearStampsForOnDemandWake, ON_DEMAND_STAMP_KEYS } from '../../../src/scheduler/on-demand-wake.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '../../../src', rel), 'utf8');

describe('on-demand wake', () => {
  afterEach(() => setOnDemandRunStart(null));

  it('clears the data job stamps on staging when asked', async () => {
    const del = vi.fn().mockResolvedValue(4);
    const out = await clearStampsForOnDemandWake({ del }, 'data', { SCRAPER_ON_DEMAND: '1', DEPLOY_SLOT: 'staging' });
    expect(out).toEqual({ cleared: true, keys: ON_DEMAND_STAMP_KEYS.data });
    expect(del).toHaveBeenCalledWith(...ON_DEMAND_STAMP_KEYS.data);
  });

  it('clears only the closed job stamp for the closed job', async () => {
    const del = vi.fn().mockResolvedValue(1);
    await clearStampsForOnDemandWake({ del }, 'closed', { SCRAPER_ON_DEMAND: '1', DEPLOY_SLOT: 'staging' });
    expect(del).toHaveBeenCalledWith('scheduler:last-run:closed-ipo-job');
  });

  it.each([
    ['an ordinary scheduled wake', { DEPLOY_SLOT: 'staging' }, 'not_requested'],
    ['any value other than 1', { SCRAPER_ON_DEMAND: 'true', DEPLOY_SLOT: 'staging' }, 'not_requested'],
    ['production', { SCRAPER_ON_DEMAND: '1', DEPLOY_SLOT: 'prod' }, 'not_staging'],
    ['an unknown slot', { SCRAPER_ON_DEMAND: '1' }, 'not_staging'],
  ])('touches nothing for %s', async (_name, env, reason) => {
    const del = vi.fn();
    expect(await clearStampsForOnDemandWake({ del }, 'data', env)).toEqual({ cleared: false, reason });
    expect(del).not.toHaveBeenCalled();
  });

  it('a job with no slot stamp (live, price, opening) clears nothing', async () => {
    const del = vi.fn();
    expect(await clearStampsForOnDemandWake({ del }, 'live', { SCRAPER_ON_DEMAND: '1', DEPLOY_SLOT: 'staging' })).toEqual({ cleared: false, reason: 'job_has_no_stamps' });
    expect(del).not.toHaveBeenCalled();
  });

  it('a Redis failure never stops the wake', async () => {
    const del = vi.fn().mockRejectedValue(new Error('redis down'));
    expect(await clearStampsForOnDemandWake({ del }, 'data', { SCRAPER_ON_DEMAND: '1', DEPLOY_SLOT: 'staging' })).toEqual({ cleared: false, reason: 'redis_failed' });
  });

  it('the stamp keys are the ones the gates read (index.ts and catch-up-cadence.ts)', () => {
    const index = read('index.ts');
    const cadence = read('scheduler/catch-up-cadence.ts');
    const prefix = /const KEY_PREFIX = '([^']+)'/.exec(cadence)?.[1];
    const constant = (name: string) => new RegExp(`${name} = '([^']+)'`).exec(index)?.[1];
    expect(ON_DEMAND_STAMP_KEYS.data).toEqual([
      constant('DISCOVERY_LAST_RUN_KEY'),
      constant('DOCUMENT_CYCLE_LAST_RUN_KEY'),
      /CHITTORGARH_LIST_LAST_RUN_KEY = '([^']+)'/.exec(read('scheduler/aggregator-cadence.ts'))?.[1],
      `${prefix}${constant('ISSUE_TYPE_FILL_CADENCE_KEY')}`,
      `${prefix}${constant('CLOSED_ROW_RECONCILE_CADENCE_KEY')}`,
      `attempt-cap:gap:${/CLOSED_ROW_RECONCILE_JOB = '([^']+)'/.exec(read('scheduler/closed-row-reconcile.ts'))?.[1]}`,
    ]);
    expect(ON_DEMAND_STAMP_KEYS.closed).toEqual([`${prefix}${constant('CLOSED_IPO_JOB_CADENCE_KEY')}`]);
  });

  it('marks the run as on-demand from its start moment, so rows tried earlier are tried once more', async () => {
    const now = new Date('2026-12-13T03:00:00.000Z');
    await clearStampsForOnDemandWake({ del: vi.fn().mockResolvedValue(4) }, 'data', { SCRAPER_ON_DEMAND: '1', DEPLOY_SLOT: 'staging' }, now);
    expect(getOnDemandRunStart()).toEqual(now);
  });

  it.each([
    ['a scheduled wake', { DEPLOY_SLOT: 'staging' }, vi.fn()],
    ['production', { SCRAPER_ON_DEMAND: '1', DEPLOY_SLOT: 'prod' }, vi.fn()],
    ['a Redis failure', { SCRAPER_ON_DEMAND: '1', DEPLOY_SLOT: 'staging' }, vi.fn().mockRejectedValue(new Error('redis down'))],
  ])('does not mark the run as on-demand for %s', async (_name, env, del) => {
    await clearStampsForOnDemandWake({ del }, 'data', env);
    expect(getOnDemandRunStart()).toBeNull();
  });
});
