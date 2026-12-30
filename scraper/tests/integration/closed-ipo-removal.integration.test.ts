// implements: D292 / requirement 2B.19, test cases 8 and 9. One whole cycle on real Postgres, in the
// order src/index.ts runs it: the status step first, then the document purge.
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { inArray, sql } from 'drizzle-orm';
import * as schema from '../../../packages/shared/src/db/schema';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const DATABASE_URL = process.env.DATABASE_URL;
const pool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });

const SEGMENTS = [
  { key: 'mainboard', segment: 'MAINBOARD', exchange: 'NSE' },
  { key: 'nse-sme', segment: 'SME', exchange: 'NSE' },
  { key: 'bse-sme', segment: 'SME', exchange: 'BSE' },
] as const;

/** A stored trading record: the daily-file close, or a listing price with the field record beside it. */
type Proof =
  | { kind: 'close'; daysAgo: number; price?: number | null }
  | { kind: 'price'; source: string; confirmedBy?: string };

interface Case {
  key: string;
  status: string;
  /** Days before today; null leaves the column empty. */
  open: number | null;
  close: number;
  listing: number | null;
  postponed?: number;
  proof?: Proof;
  /** The reason the file is kept; null when it is removed; undefined when only "kept" is asserted. */
  keptAs?: string | null;
  kept: boolean;
}

const orders = (items: number[]): number[][] =>
  items.length <= 1 ? [items] : items.flatMap((x, i) => orders([...items.slice(0, i), ...items.slice(i + 1)]).map((r) => [x, ...r]));

/** Every order of open, close, listing and postponed days, stored LISTED and CLOSED, with and without proof. */
const ORDER_CASES: Case[] = orders([90, 80, 70, 60]).flatMap(([open, close, listing, postponed], n) =>
  ['LISTED', 'CLOSED'].flatMap((status) =>
    [false, true].map((traded) => ({
      key: `o${n}-${status.toLowerCase()}-${traded ? 'traded' : 'no'}`,
      status,
      open,
      close,
      listing,
      postponed,
      ...(traded ? { proof: { kind: 'close' as const, daysAgo: 40 } } : {}),
      // Days are "ago", so a smaller number is a later day: open after close is open < close.
      kept: !traded || open < close,
    }))
  )
);

const OLD = { open: 64, close: 60, listing: 55 };
const CASES: Case[] = [
  { key: 'daily-close', status: 'LISTED', ...OLD, proof: { kind: 'close', daysAgo: 55 }, keptAs: null, kept: false },
  { key: 'closed-with-close', status: 'CLOSED', ...OLD, proof: { kind: 'close', daysAgo: 50 }, keptAs: null, kept: false },
  { key: 'exchange-price', status: 'LISTED', ...OLD, proof: { kind: 'price', source: 'NSE' }, keptAs: null, kept: false },
  { key: 'confirmed-price', status: 'LISTED', ...OLD, proof: { kind: 'price', source: 'CHITTORGARH', confirmedBy: 'BSE' }, keptAs: null, kept: false },
  { key: 'website-price', status: 'LISTED', ...OLD, proof: { kind: 'price', source: 'CHITTORGARH' }, keptAs: 'keep_no_trade_proof', kept: true },
  { key: 'untraded-day', status: 'LISTED', ...OLD, proof: { kind: 'close', daysAgo: 55, price: null }, keptAs: 'keep_no_trade_proof', kept: true },
  { key: 'traded-before-listing', status: 'LISTED', ...OLD, proof: { kind: 'close', daysAgo: 58 }, keptAs: 'keep_no_trade_proof', kept: true },
  { key: 'no-proof', status: 'LISTED', ...OLD, keptAs: 'keep_no_trade_proof', kept: true },
  // Review 4, B1: postponed before its planned close, relaunched still carrying the old dates.
  { key: 'postponed-before-close', status: 'UPCOMING', ...OLD, postponed: 70, keptAs: 'keep_no_trade_proof', kept: true },
  { key: 'upcoming', status: 'UPCOMING', open: 64, close: 60, listing: null, keptAs: 'keep_no_trade_proof', kept: true },
  { key: 'open-no-open-date', status: 'OPEN', open: null, close: 60, listing: null, keptAs: 'keep_no_trade_proof', kept: true },
];

const rows = SEGMENTS.flatMap((s, i) =>
  [...CASES, ...ORDER_CASES].map((c, j) => ({
    ...c,
    ...s,
    name: `${s.key}-${c.key}`,
    slug: `d292-${s.key}-${c.key}`,
    id: `00000000-0000-4000-8000-0000d292${i}${String(j).padStart(3, '0')}`,
  }))
);
const IDS = rows.map((r) => r.id);
const ago = (days: number | null) => (days === null ? sql`NULL` : sql.raw(`CURRENT_DATE - ${days}`));

describe.skipIf(!DATABASE_URL)('D292: status step, then purge, on real Postgres', () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let storeDir: string;
  const previousStore = process.env.PROSPECTUS_STORE_DIR;
  const info: unknown[][] = [];
  const file = (id: string) => path.join(storeDir, id, `rhp-${'a'.repeat(8)}.pdf`);
  const clear = () => db.delete(schema.ipos).where(inArray(schema.ipos.id, IDS));

  // Several hundred rows: every order, status and segment.
  beforeAll(async () => {
    db = drizzle(pool, { schema });
    await clear();
    storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'd292-cycle-'));
    process.env.PROSPECTUS_STORE_DIR = storeDir;

    for (const r of rows) {
      await db.execute(sql`
        INSERT INTO ipos (id, company_name, slug, status, segment, offering_type, listing_exchanges,
                          open_date, close_date, listing_date)
        VALUES (${r.id}, ${`D292 ${r.name}`}, ${r.slug}, ${r.status}, ${r.segment}, 'IPO',
                ${JSON.stringify([r.exchange])}::jsonb, ${ago(r.open)}, ${ago(r.close)}, ${ago(r.listing)})`);
      if (r.postponed !== undefined) {
        await db.execute(sql`UPDATE ipos SET postponed_at = ${ago(r.postponed)} + time '06:00' WHERE id = ${r.id}`);
      }
      if (r.proof?.kind === 'close') {
        const price = r.proof.price === undefined ? 101 : r.proof.price;
        await db.execute(sql`INSERT INTO listing_daily_closes (ipo_id, trade_date, exchange, close_price)
          VALUES (${r.id}, ${ago(r.proof.daysAgo)}, ${r.exchange}, ${price})`);
      }
      if (r.proof?.kind === 'price') {
        const lineage = r.proof.confirmedBy ? JSON.stringify({ confirmedBy: r.proof.confirmedBy, confirmedValue: '101.00' }) : null;
        await db.execute(sql`INSERT INTO listing_performance (ipo_id, listing_date, listing_price, data_source)
          VALUES (${r.id}, ${ago(r.listing)}, 101, 'SCRAPER')`);
        await db.execute(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, data_lineage)
          VALUES (${r.id}, 'listing_performance', 'listingPrice', ${r.proof.source}, ${lineage}::jsonb)`);
      }
      await fsp.mkdir(path.join(storeDir, r.id), { recursive: true });
      await fsp.writeFile(file(r.id), Buffer.alloc(2 * 1048576));
    }

    const { logger } = await import('../../src/utils/logger.js');
    const spy = vi.spyOn(logger, 'info').mockImplementation(((...args: unknown[]) => {
      info.push(args);
    }) as never);
    const { updateIPOStatuses } = await import('../../../web/lib/services/status-updater-service.js');
    await updateIPOStatuses();
    const { runDocumentPurge } = await import('../../src/services/document-cycle.js');
    await runDocumentPurge();
    spy.mockRestore();
  }, 120_000);

  afterAll(async () => {
    await clear();
    await pool.end();
    if (previousStore === undefined) delete process.env.PROSPECTUS_STORE_DIR;
    else process.env.PROSPECTUS_STORE_DIR = previousStore;
    await fsp.rm(storeDir, { recursive: true, force: true });
  });

  it('the status step ran before the purge and moved the old dates on', async () => {
    const stored = (await db.execute(sql`SELECT slug, status::text AS status FROM ipos WHERE slug LIKE 'd292-%'`))
      .rows as Array<{ slug: string; status: string }>;
    const status = new Map(stored.map((s) => [s.slug, s.status]));
    expect(status.get('d292-mainboard-upcoming')).toBe('CLOSED');
    // The old listing date alone is enough for the status step to say LISTED.
    expect(status.get('d292-mainboard-postponed-before-close')).toBe('LISTED');
  });

  it.each(rows)('$name', (r) => {
    expect(fs.existsSync(file(r.id))).toBe(r.kept);
  });

  it('names every kept IPO in the daily list with its size and reason', () => {
    const list = info.find(([, message]) => String(message).startsWith('Kept:'));
    const named = (list?.[0] as { ipos: Array<{ ipo: string; mb: number; reason: string }> } | undefined)?.ipos ?? [];
    const bySlug = new Map(named.map((n) => [n.ipo, n]));
    for (const r of rows.filter((x) => x.kept)) {
      expect(bySlug.get(r.slug), r.slug).toMatchObject(r.keptAs ? { mb: 2, reason: r.keptAs } : { mb: 2 });
    }
  });
});
