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

interface Case {
  key: string;
  status: string;
  opened: boolean;
  listed: boolean;
  /** Stored POSTPONED first, so the database stamps postponed_at, then released. */
  relaunched?: boolean;
  /** The reason the file is kept; null when it is removed. */
  keptAs: string | null;
}

const CASES: Case[] = [
  { key: 'listed', status: 'LISTED', opened: true, listed: true, keptAs: null },
  { key: 'upcoming', status: 'UPCOMING', opened: true, listed: false, keptAs: 'keep_not_listed' },
  { key: 'open', status: 'OPEN', opened: true, listed: false, keptAs: 'keep_not_listed' },
  { key: 'closed', status: 'CLOSED', opened: true, listed: false, keptAs: 'keep_not_listed' },
  { key: 'closed-no-open-date', status: 'CLOSED', opened: false, listed: false, keptAs: 'keep_not_listed' },
  { key: 'relaunched', status: 'UPCOMING', opened: true, listed: false, relaunched: true, keptAs: 'keep_relaunched' },
  { key: 'relaunched-listing-date', status: 'UPCOMING', opened: true, listed: true, relaunched: true, keptAs: 'keep_relaunched' },
];

const rows = SEGMENTS.flatMap((s, i) =>
  CASES.map((c, j) => ({
    ...c,
    ...s,
    name: `${s.key}-${c.key}`,
    slug: `d292-${s.key}-${c.key}`,
    id: `00000000-0000-4000-8000-0000d292${i}${String(j).padStart(3, '0')}`,
  }))
);
const IDS = rows.map((r) => r.id);

describe.skipIf(!DATABASE_URL)('D292: status step, then purge, on real Postgres', () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let storeDir: string;
  const previousStore = process.env.PROSPECTUS_STORE_DIR;
  const info: unknown[][] = [];
  const file = (id: string) => path.join(storeDir, id, `rhp-${'a'.repeat(8)}.pdf`);
  const clear = () => db.delete(schema.ipos).where(inArray(schema.ipos.id, IDS));

  beforeAll(async () => {
    db = drizzle(pool, { schema });
    await clear();
    storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'd292-cycle-'));
    process.env.PROSPECTUS_STORE_DIR = storeDir;

    for (const r of rows) {
      await db.execute(sql`
        INSERT INTO ipos (id, company_name, slug, status, segment, offering_type, listing_exchanges,
                          open_date, close_date, listing_date)
        VALUES (${r.id}, ${`D292 ${r.name}`}, ${r.slug}, ${r.relaunched ? 'POSTPONED' : r.status}, ${r.segment}, 'IPO',
                ${JSON.stringify([r.exchange])}::jsonb,
                ${r.opened ? sql`CURRENT_DATE - 64` : sql`NULL`}, CURRENT_DATE - 60,
                ${r.listed ? sql`CURRENT_DATE - 55` : sql`NULL`})`);
      if (r.relaunched) await db.execute(sql`UPDATE ipos SET status = ${r.status} WHERE id = ${r.id}`);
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
  });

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
    expect(status.get('d292-mainboard-relaunched')).toBe('CLOSED');
    // The old listing date alone is enough for the status step to say LISTED.
    expect(status.get('d292-mainboard-relaunched-listing-date')).toBe('LISTED');
  });

  it.each(rows)('$name', (r) => {
    expect(fs.existsSync(file(r.id))).toBe(r.keptAs !== null);
  });

  it('names every kept IPO in the daily list with its size and reason', () => {
    const list = info.find(([, message]) => String(message).startsWith('Kept:'));
    const named = (list?.[0] as { ipos: Array<{ ipo: string; mb: number; reason: string }> } | undefined)?.ipos ?? [];
    expect(named.filter((n) => n.ipo.startsWith('d292-')).sort((a, b) => a.ipo.localeCompare(b.ipo))).toEqual(
      rows
        .filter((r) => r.keptAs !== null)
        .map((r) => ({ ipo: r.slug, mb: 2, reason: r.keptAs }))
        .sort((a, b) => a.ipo.localeCompare(b.ipo))
    );
  });
});
