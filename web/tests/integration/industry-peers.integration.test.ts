import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { like } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { loadIndustryPeers } from '@/lib/services/industry-peers';
import { getIndustryPeersKey } from '@/lib/cache/cache-keys';
import { getRedisClient } from '@/lib/cache/redis-client';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const PREFIX = 'Industry Peer Fixture';
const SECTOR = 'Industry Peer Fixture Textiles';
const NOW = new Date('2026-12-24T09:00:00Z');
let pool: Pool;
let db: ReturnType<typeof drizzle>;
let selfId: string;

async function seed(name: string, over: Record<string, unknown> = {}, listing?: Record<string, unknown>) {
  const [row] = await db
    .insert(schema.ipos)
    .values({
      companyName: `${PREFIX} ${name}`, slug: `industry-peer-${name.toLowerCase()}`, status: 'LISTED', segment: 'SME',
      offeringType: 'IPO', listingDate: '2026-11-05', sector: SECTOR, priceRangeMax: 53, issueSize: '306800000', ...over,
    } as never)
    .returning({ id: schema.ipos.id });
  if (listing) await db.insert(schema.listingPerformance).values({ ipoId: row.id, dataSource: 'SCRAPER', ...listing } as never);
  return row.id;
}
const cleanup = () => db.delete(schema.ipos).where(like(schema.ipos.companyName, `${PREFIX}%`));

beforeAll(async () => {
  pool = createUtcPool({ connectionString: process.env.DATABASE_URL });
  db = drizzle(pool, { schema });
  await cleanup();
  // The list is cached per industry; a rerun within 5 minutes would read the previous run's ids.
  await getRedisClient().del(getIndustryPeersKey(SECTOR));
  selfId = await seed('Self');
  await seed('Open', {}, { listingPrice: 57, listingOpenPrice: '57.10', issuePrice: 53, listingGainPercent: '7.74' });
  await seed('CloseOnly', { listingDate: '2026-10-05' }, { listingPrice: 60, issuePrice: 53, listingGainPercent: '13.21' });
  await seed('Band', { listingDate: '2026-09-05', priceRangeMin: 50 });
  await seed('Hidden', { hiddenAt: new Date('2026-12-01T00:00:00Z') });
  await seed('TooOld', { listingDate: '2025-12-01' });
  await seed('Future', { listingDate: '2026-12-30' });
  await seed('OtherSector', { sector: 'Industry Peer Fixture Coal' });
  await seed('Closed', { status: 'CLOSED' });
  await seed('Ofs', { offeringType: 'OFS' });
});
afterAll(async () => { await cleanup(); await pool.end(); });

describe('loadIndustryPeers', () => {
  it('returns only visible IPOs of the industry listed in the past 12 months, never itself', async () => {
    const peers = await loadIndustryPeers({ id: selfId, sector: SECTOR }, NOW);
    expect(peers.map((p) => p.companyName.replace(`${PREFIX} `, ''))).toEqual(['Open', 'CloseOnly', 'Band']);
    expect(peers[2].issuePrice).toBeNull();
  });

  it('gives a listing-day gain only where an exchange opening price backs it', async () => {
    const [open, closeOnly] = await loadIndustryPeers({ id: selfId, sector: SECTOR }, NOW);
    expect(open).toMatchObject({ listingDayGain: 7.74, issuePrice: 53, peRatio: null, currentGain: null });
    expect(closeOnly.listingDayGain).toBeNull();
    expect(closeOnly.issuePrice).toBe(53);
  });

  it('returns nothing for an IPO with no industry', async () => {
    expect(await loadIndustryPeers({ id: selfId, sector: null }, NOW)).toEqual([]);
  });
});
