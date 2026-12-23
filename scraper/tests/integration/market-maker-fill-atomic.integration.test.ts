/**
 * E-market-maker-fill-hardening: the portion and its NSE source row are written both or neither, against real
 * Postgres. Real `makeMarketMakerFillDeps`; only the source-row insert is made to fail once.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Redis } from 'ioredis';
import { db, pool, closePool } from '../../../packages/shared/src/db/index';
import { FieldSourcesRepository } from '@ipodhan/shared';
import { makeMarketMakerFillDeps } from '../../src/services/market-maker-fill';

const DATABASE_URL = process.env.DATABASE_URL;
const SLUG = 'market-maker-atomic-fixture-ltd';
let redis: Redis | null = null;
let ipoId = '';

const stored = async () => ({
  value: (await pool.query('SELECT market_maker_shares AS v FROM ipo_details WHERE ipo_id = $1', [ipoId])).rows[0]?.v ?? null,
  sources: (await pool.query("SELECT source FROM field_sources WHERE ipo_id = $1 AND field_name = 'marketMakerShares'", [ipoId])).rows.map((r) => r.source),
});
const cleanup = async () => { await pool.query('DELETE FROM ipos WHERE slug = $1', [SLUG]); };

beforeAll(async () => {
  if (!DATABASE_URL) return;
  const current = (await pool.query('select current_database()')).rows[0].current_database as string;
  if (current !== 'ipodhan_test') throw new Error(`Refusing to run: connected to '${current}', not 'ipodhan_test'.`);
  redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { db: 1 });
});
beforeEach(async () => {
  if (!DATABASE_URL) return;
  await cleanup();
  ipoId = (await pool.query(
    `INSERT INTO ipos (company_name, slug, segment, offering_type, status, created_at, updated_at)
     VALUES ('Market Maker Atomic Fixture Ltd.', $1, 'SME', 'IPO', 'UPCOMING', now(), now()) RETURNING id`, [SLUG])).rows[0].id;
});
afterAll(async () => {
  if (!DATABASE_URL) return;
  await cleanup();
  await redis?.quit();
  await closePool();
});

describe.skipIf(!DATABASE_URL)('market maker fill write is atomic', () => {
  const write = () => makeMarketMakerFillDeps(db, redis!, { info: () => {}, warn: () => {} })
    .write(ipoId, 162000, 'https://www.nseindia.com/market-data/issue-information?symbol=X&series=SME');

  it('keeps neither half when the source row fails, and both on the retry', async () => {
    const spy = vi.spyOn(FieldSourcesRepository.prototype, 'trackFieldUpdate').mockRejectedValueOnce(new Error('source row failed'));
    await expect(write()).rejects.toThrow('source row failed');
    spy.mockRestore();
    expect(await stored()).toEqual({ value: null, sources: [] });

    await expect(write()).resolves.toEqual({ written: true });
    expect(await stored()).toEqual({ value: '162000', sources: ['NSE'] });
  });
});
