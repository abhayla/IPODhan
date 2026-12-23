import { describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { SubscriptionRepository } from '@ipodhan/shared';
import { createSubscriptionSnapshot } from '../../../src/services/data-persister.js';

vi.mock('../../../src/services/live-step-ledger.js', () => ({ recordLiveStep: vi.fn(async () => undefined) }));

// D59: once any exchange reading exists for an IPO, Chittorgarh's figure is never shown again.
const IPO = '8d1c363a-9985-4ab2-9c63-a1d312ef0078';
const reading = {
  ipoCompanyName: 'Harit Industries Limited',
  qibSubscription: 12,
  niiSubscription: 9,
  retailSubscription: 7,
  totalSubscription: 9.5,
  timestamp: new Date(),
};

// The real repository over a stub database that applies the scope predicate it is given.
function repo(...scopes: (string | null)[]) {
  const rows = scopes.map((scope, i) => ({ id: `row-${i}`, scope, totalSubscription: '2.00' }));
  const inserted: unknown[] = [];
  const matching = (where: unknown) => {
    const { sql, params } = new PgDialect().sqlToQuery(where as never);
    if (sql.includes('"scope" is not null')) return rows.filter((r) => r.scope !== null);
    if (sql.includes('"scope" is null')) return rows.filter((r) => r.scope === null || r.scope === 'CONSOLIDATED');
    return rows.filter((r) => params.includes(r.scope));
  };
  const query = (found: unknown[]) => {
    const q = { orderBy: () => q, limit: async () => found };
    return q;
  };
  const db = {
    select: () => ({ from: () => ({ where: (w: unknown) => query(matching(w)) }) }),
    insert: () => ({ values: (v: unknown) => ({ returning: async () => (inserted.push(v), [{ id: 'snap-1' }]) }) }),
  };
  const redis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] };
  return { repository: new SubscriptionRepository(db as never, redis as never), inserted };
}

const store = (r: ReturnType<typeof repo>, source: string) =>
  createSubscriptionSnapshot(r.repository, IPO, reading as never, { source });

describe('subscription door -- an aggregator never follows an exchange reading (D59)', () => {
  it.each(['BSE_ONLY', 'NSE_ONLY', 'CONSOLIDATED'])('refuses CHITTORGARH after a %s reading, even a higher figure', async (scope) => {
    const r = repo(scope);
    expect(await store(r, 'CHITTORGARH')).toBeNull();
    expect(r.inserted).toHaveLength(0);
  });

  it('refuses it when an unlabelled row sits beside the exchange row', async () => {
    const r = repo(null, 'BSE_ONLY');
    expect(await store(r, 'CHITTORGARH')).toBeNull();
  });

  it('still takes an exchange reading after an exchange reading', async () => {
    const r = repo('BSE_ONLY');
    expect(await store(r, 'BSE')).toBe('snap-1');
  });

  it('takes an aggregator figure when no exchange has been read', async () => {
    const r = repo(null);
    expect(await store(r, 'CHITTORGARH')).toBe('snap-1');
  });
});
