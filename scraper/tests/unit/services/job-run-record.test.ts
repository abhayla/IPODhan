import { describe, it, expect, vi, beforeEach } from 'vitest';

const inserted: any[] = [];
const updated: any[] = [];
let insertError: Error | null = null;
let updateError: Error | null = null;

vi.mock('@ipodhan/shared', () => ({
  db: {
    insert: () => ({
      values: (v: any) => {
        const write = async () => {
          if (insertError) throw insertError;
          inserted.push(v);
          return [{ id: `row-${inserted.length}` }];
        };
        return { returning: write, then: (ok: any, no: any) => write().then(ok, no) };
      },
    }),
    update: () => ({
      set: (v: any) => ({
        where: async () => {
          if (updateError) throw updateError;
          updated.push(v);
        },
      }),
    }),
  },
}));

const alerted: Array<[string, string | null]> = [];
vi.mock('../../../src/services/job-failure-alerts.js', () => ({
  alertFailedRun: async (job: string, reason: string | null) => void alerted.push([job, reason]),
}));

import { startJobRun, endJobRun, noteJobSkipped, noteJobFailure, noteJobRemark, recordJobRun } from '../../../src/services/job-run-record.js';

describe('job run record (requirement 1.13)', () => {
  beforeEach(() => {
    inserted.length = 0;
    updated.length = 0;
    insertError = null;
    updateError = null;
  });

  it('keeps a remark on a run that fails for another reason', async () => {
    startJobRun('data');
    noteJobRemark('kept our value');
    noteJobFailure('BSE list not read');
    await endJobRun(1);
    expect(updated[0]).toMatchObject({ status: 'failed', reason: 'BSE list not read; kept our value' });
  });

  it('writes the start at once, then the end and result on the same row', async () => {
    startJobRun('price');
    await endJobRun(0);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ step: 'job:price', status: 'running', reason: 'started', durationMs: 0 });
    // Ordered against database-stamped times, so the database clock dates it (column default).
    expect(inserted[0]).not.toHaveProperty('createdAt');
    expect(updated).toEqual([expect.objectContaining({ status: 'ok', reason: null, durationMs: expect.any(Number) })]);
  });

  it('records a skip with its reason', async () => {
    startJobRun('closed');
    noteJobSkipped('heavy lock held');
    await endJobRun(0);
    expect(updated[0]).toMatchObject({ status: 'skipped', reason: 'heavy lock held' });
  });

  it('records a failure with its reason, the exit code when none was noted, and a signal', async () => {
    startJobRun('live');
    noteJobFailure('NSE timed out');
    await endJobRun(1);
    startJobRun('live');
    await endJobRun(1);
    startJobRun('data');
    await endJobRun(130);
    expect(updated.map((u) => [u.status, u.reason])).toEqual([
      ['failed', 'NSE timed out'],
      ['failed', 'exit code 1'],
      ['failed', 'stopped by a signal'],
    ]);
  });

  it('a second end changes nothing', async () => {
    startJobRun('data');
    await endJobRun(1);
    await endJobRun(0);
    expect(updated).toHaveLength(1);
  });

  it('a database that is down never fails the job', async () => {
    insertError = new Error('connection refused');
    startJobRun('opening');
    await expect(endJobRun(0)).resolves.toBeUndefined();
    await expect(recordJobRun('withdrawal', async () => 7, () => null)).resolves.toBe(7);
  });

  it('writes the whole run at the end when only the start write failed', async () => {
    insertError = new Error('blip');
    startJobRun('opening');
    await new Promise((r) => setImmediate(r));
    insertError = null;
    await endJobRun(0);
    expect(inserted).toEqual([expect.objectContaining({ step: 'job:opening', status: 'ok', createdAt: expect.anything() })]);
  });

  it('a failed end write is swallowed', async () => {
    updateError = new Error('db gone');
    startJobRun('data');
    await expect(endJobRun(0)).resolves.toBeUndefined();
  });

  it('a job inside another one records ok, a judged failure, or a throw', async () => {
    await recordJobRun('withdrawal', async () => 1, () => null);
    await recordJobRun('withdrawal', async () => 2, () => 'exchange list not read');
    await expect(recordJobRun('withdrawal', async () => Promise.reject(new Error('boom')), () => null)).rejects.toThrow('boom');
    expect(updated.map((u) => [u.status, u.reason])).toEqual([['ok', null], ['failed', 'exchange list not read'], ['failed', 'boom']]);
  });
});
