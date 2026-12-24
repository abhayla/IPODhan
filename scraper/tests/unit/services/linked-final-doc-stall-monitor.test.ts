import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/services/owner-notify.js', () => ({ notifyOwner: vi.fn() }));

import { notifyOwner } from '../../../src/services/owner-notify.js';
import {
  checkLinkedFinalDocStall,
  recordLinkedDocProgress,
  LINKED_DOC_STALL_LIMIT_MS,
} from '../../../src/services/linked-final-doc-stall-monitor.js';

function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => void store.set(k, v),
    del: async (k: string) => void store.delete(k),
  };
}

const t0 = new Date('2026-12-26T04:00:00Z');
const later = (ms: number) => new Date(t0.getTime() + ms);

describe('checkLinkedFinalDocStall', () => {
  let redis: ReturnType<typeof fakeRedis>;
  const check = (now: Date, queued: number, enabled = true) =>
    checkLinkedFinalDocStall({ enabled, redis, now, countQueued: async () => queued });

  beforeEach(() => {
    redis = fakeRedis();
    vi.mocked(notifyOwner).mockClear();
  });

  it('does nothing while the flag is off', async () => {
    expect(await check(t0, 70, false)).toBe('off');
    expect(redis.store.size).toBe(0);
  });

  it('gives a newly switched-on batch three nights before it pages', async () => {
    expect(await check(t0, 70)).toBe('ok');
    expect(await check(later(LINKED_DOC_STALL_LIMIT_MS), 70)).toBe('ok');
    expect(await check(later(LINKED_DOC_STALL_LIMIT_MS + 1), 70)).toBe('stalled');
    expect(notifyOwner).toHaveBeenCalledTimes(1);
  });

  it('stays quiet while nights keep taking documents', async () => {
    await check(t0, 70);
    await recordLinkedDocProgress(redis, later(LINKED_DOC_STALL_LIMIT_MS));
    expect(await check(later(LINKED_DOC_STALL_LIMIT_MS * 2), 60)).toBe('ok');
    expect(notifyOwner).not.toHaveBeenCalled();
  });

  it('forgets the clock once the queue is empty, so a new document gets its own grace', async () => {
    await check(t0, 70);
    expect(await check(later(1000), 0)).toBe('empty');
    expect(await check(later(LINKED_DOC_STALL_LIMIT_MS * 3), 1)).toBe('ok');
  });

  it('is called by the watchdog, and the nightly run records its progress', () => {
    const src = (p: string) => readFileSync(resolve(__dirname, '../../../src', p), 'utf8');
    expect(src('index.ts')).toContain('await checkLinkedFinalDocStall(linkedFinalDocStallDeps(new Date()))');
    expect(src('services/linked-final-doc-wake.ts')).toMatch(/summary\.attempted > 0\) await recordLinkedDocProgress/);
  });
});
