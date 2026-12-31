/**
 * The browser tests restore a snapshot with fixed dates; scripts/tests/refresh-sample-dates.sql moves it to the day of
 * the run. Runs the real script against a throwaway schema inside a rolled-back transaction.
 */
import { readFileSync } from 'fs';
import path from 'path';
import type { PoolClient } from 'pg';
import { afterAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const SQL = readFileSync(path.resolve(__dirname, '../../../scripts/tests/refresh-sample-dates.sql'), 'utf8');
const AGE = 40;

// open_date, close_date, listing_date as days from the day the snapshot was made.
const KINDS: Record<string, [number, number, number | null]> = {
  OPEN: [-1, 1, 9],
  UPCOMING: [10, 12, null],
  CLOSED: [-6, -2, 5],
  LISTED: [-30, -28, -20],
};
const BOARDS: [string, string, string][] = [
  ['main', 'MAINBOARD', '["NSE", "BSE"]'],
  ['sme-nse', 'SME', '["NSE"]'],
  ['sme-bse', 'SME', '["BSE"]'],
];

describe('e2e sample data dates', () => {
  const pool = createUtcPool({ connectionString: process.env.DATABASE_URL, max: 1 });
  let db: PoolClient;

  async function seed(skip?: string) {
    for (const [status, [open, close, listing]] of Object.entries(KINDS)) {
      for (const [board, segment, exchanges] of BOARDS) {
        const slug = `${status.toLowerCase()}-${board}`;
        if (slug === skip) continue;
        await db.query(
          `INSERT INTO ipos (company_name, slug, status, segment, listing_exchanges, open_date, close_date, listing_date, created_at, updated_at)
           SELECT $1::text, $1::text, $2, $3, $4, d + $5::int, d + $6::int, d + $7::int, made, made
           FROM (SELECT (now() AT TIME ZONE 'UTC') - make_interval(days => $8) AS made) m,
                LATERAL (SELECT (m.made AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date AS d) x`,
          [slug, status, segment, exchanges, open, close, listing, AGE]
        );
      }
    }
  }

  const fromToday = async (slug: string) =>
    (
      await db.query(
        `SELECT open_date - t AS open, close_date - t AS close, listing_date - t AS listing
         FROM ipos, (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS t) x WHERE slug = $1`,
        [slug]
      )
    ).rows[0];

  beforeEach(async () => {
    db = await pool.connect();
    await db.query('BEGIN');
    await db.query('CREATE SCHEMA e2e_sample_dates');
    await db.query('CREATE TABLE e2e_sample_dates.ipos (LIKE public.ipos INCLUDING DEFAULTS)');
    await db.query('CREATE TABLE e2e_sample_dates.market_holidays (date date)');
    await db.query('CREATE TABLE e2e_sample_dates.listing_performance (LIKE public.listing_performance INCLUDING DEFAULTS)');
    await db.query('SET LOCAL search_path TO e2e_sample_dates, public');
  });

  afterEach(async () => {
    await db.query('ROLLBACK');
    db.release();
  });

  afterAll(async () => {
    await pool.end();
  });

  it('puts every kind of IPO back where it stood on the day the snapshot was made', async () => {
    await seed();
    await db.query(`INSERT INTO market_holidays VALUES ('2026-01-26')`);
    await db.query(SQL);
    await db.query(SQL); // a second run must not move the dates again

    for (const [status, [open, close, listing]] of Object.entries(KINDS)) {
      for (const [board] of BOARDS) {
        const now = await fromToday(`${status.toLowerCase()}-${board}`);
        // Early in a year a listing is moved on into the trackers' year, with its open and close dates.
        const moved = status === 'LISTED' ? now.listing - (listing as number) : 0;
        expect(moved).toBeGreaterThanOrEqual(0);
        expect(now).toEqual({ open: open + moved, close: close + moved, listing: listing === null ? null : listing + moved });
      }
    }
    const holiday = await db.query('SELECT date::text AS date FROM market_holidays');
    expect(holiday.rows[0].date).toBe('2026-01-26');
  });

  it('gives the trackers a listed IPO of this year with its open price and a fresh quote', async () => {
    await seed();
    await db.query(`UPDATE ipos SET open_date = open_date - 400, close_date = close_date - 400, listing_date = listing_date - 400
                    WHERE status = 'LISTED'`);
    await db.query(`INSERT INTO listing_performance (ipo_id, listing_price, issue_price, current_price, listing_date)
                    SELECT id, 120, 100, 130, listing_date FROM ipos WHERE slug = 'listed-main'`);
    await db.query(SQL);

    const { rows } = await db.query(
      `SELECT extract(year FROM i.listing_date) = extract(year FROM t.last_day) AS this_year,
              i.listing_date <= t.last_day AS shown, l.listing_date = i.listing_date AS same_day,
              l.listing_open_price::float AS open_price, l.current_price_nse::float AS quote,
              l.current_price_nse_as_of > (now() AT TIME ZONE 'UTC') - interval '1 day' AS fresh
       FROM ipos i JOIN listing_performance l ON l.ipo_id = i.id,
            (SELECT (now() AT TIME ZONE 'UTC')::date - 1 AS last_day) t`
    );
    expect(rows).toEqual([{ this_year: true, shown: true, same_day: true, open_price: 120, quote: 130, fresh: true }]);
  });

  it('stops with the missing kind named', async () => {
    await seed('open-sme-bse');
    await expect(db.query(SQL)).rejects.toThrow('sample data has no OPEN BSE SME');
  });
});
