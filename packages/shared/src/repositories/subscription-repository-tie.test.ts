import { describe, it, expect } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { SubscriptionRepository } from './subscription-repository';

// Review of PR 2087 (W3): NSE and BSE readings carry the exchange's time, so two rows can tie on it.
describe('findLatest with two readings at the same exchange time', () => {
  it('puts the larger total first (a total never falls during bidding)', async () => {
    let order: unknown[] = [];
    const chain: any = {
      select: () => chain,
      from: () => chain,
      where: () => chain,
      orderBy: (...args: unknown[]) => ((order = args), chain),
      limit: async () => [],
    };
    const redis: any = { get: async () => null, setex: async () => 'OK', set: async () => 'OK' };

    await new SubscriptionRepository(chain, redis).findLatest('ipo-1');

    const rendered = order.map((o) => new PgDialect().sqlToQuery(sql`${o}`).sql);
    expect(rendered).toEqual(['"subscriptions"."timestamp" desc', '"subscriptions"."total_subscription" desc']);
  });
});
