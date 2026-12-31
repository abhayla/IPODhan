import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import type { drizzle } from 'drizzle-orm/node-postgres';
import { sql, inArray, like, or } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository, SOURCE_KEY_NO_WRITE_ERROR_NAMES } from '@ipodhan/shared';
import { upsertIPO } from '../../src/services/data-persister.js';
import { transformIPOData } from '../../src/scrapers/nse-api-client.js';
import { getTestDb, cleanupTestDb } from '../test-utils/db.js';

/**
 * Requirement 3.9 / OD-70: a rights issue, buyback, tender offer or offer for sale gets its own record or
 * none, whichever identifier or name it arrives with. Table: record type x the key that matches x board,
 * through the real save path (`upsertIPO`: resolve, then create) on Postgres (ipodhan_test).
 */
const DATABASE_URL = process.env.DATABASE_URL;
const noRedis = {
  get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0,
  keys: async () => [], scan: async () => ['0', []],
} as never;

const PREFIX = 'Wthreezeroone';
const ISIN = 'INE0W3010019';
const SYMBOL = 'W3ZEROONE';

type Board = { board: string; segment: 'MAINBOARD' | 'SME'; exchange: 'NSE' | 'BSE' };
const BOARDS: Board[] = [
  { board: 'mainboard', segment: 'MAINBOARD', exchange: 'NSE' },
  { board: 'NSE SME', segment: 'SME', exchange: 'NSE' },
  { board: 'BSE SME', segment: 'SME', exchange: 'BSE' },
];
const KEYS = ['ISIN', 'symbol', 'name', 'saved source key'] as const;
const TYPES = [
  { label: 'IPO', type: 'IPO', stated: true, joins: true },
  { label: 'not stated', type: 'IPO', stated: false, joins: true },
  { label: 'FPO', type: 'FPO', stated: false, joins: true },
  { label: 'OFS', type: 'OFS', stated: true, joins: false },
  { label: 'RIGHTS', type: 'RIGHTS', stated: false, joins: false },
  { label: 'BUYBACK', type: 'BUYBACK', stated: false, joins: false },
  { label: 'TENDER', type: 'TENDER', stated: false, joins: false },
  { label: 'NCD', type: 'NCD', stated: false, joins: false },
  { label: 'BONDS', type: 'BONDS', stated: false, joins: false },
  { label: 'REITS', type: 'REITS', stated: false, joins: false },
  { label: 'INVITS', type: 'INVITS', stated: false, joins: false },
];
const TRUSTS = ['REITS', 'INVITS'];

const sourceKey = (exchange: 'NSE' | 'BSE') =>
  exchange === 'NSE'
    ? { source: 'NSE' as const, keyType: 'NSE_ISSUE' as const, keyValue: `${SYMBOL}|EQ` }
    : { source: 'BSE' as const, keyType: 'BSE_IPO_NO' as const, keyValue: '990301' };

describe.skipIf(!DATABASE_URL)('a later corporate event never enters the IPO record (3.9)', () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let repo: IPORepository;

  const mine = () => db.select().from(schema.ipos).where(like(schema.ipos.companyName, `${PREFIX}%`));

  async function cleanup() {
    const rows = await db.select({ id: schema.ipos.id }).from(schema.ipos)
      .where(or(like(schema.ipos.companyName, `${PREFIX}%`), like(schema.ipos.slug, 'wthreezeroone%')));
    await db.execute(sql`DELETE FROM audit_logs WHERE action_type IN ('IDENTITY_HELD_FOR_REVIEW', 'IDENTITY_HOLD_OVERRIDDEN')`);
    const ids = rows.map((r) => r.id);
    if (ids.length === 0) return;
    for (const table of [schema.ipoSourceKeys, schema.fieldSources, schema.dataConflicts, schema.ipoSlugRedirects] as const) {
      await db.delete(table).where(inArray(table.ipoId, ids));
    }
    await db.delete(schema.ipos).where(inArray(schema.ipos.id, ids));
  }

  async function seedPage(b: Board) {
    const [page] = await db.insert(schema.ipos).values({
      companyName: `${PREFIX} Industries Limited`, slug: 'wthreezeroone-industries-ltd', segment: b.segment,
      offeringType: 'IPO', status: 'CLOSED', symbol: SYMBOL, isin: ISIN, openDate: '2026-12-01', closeDate: '2026-12-03',
      priceRangeMin: 100, priceRangeMax: 105, lotSize: 1200, listingExchanges: [b.exchange],
    } as never).returning();
    return page;
  }

  async function send(record: Record<string, unknown>, source: string): Promise<'saved' | 'nothing'> {
    try {
      await upsertIPO(repo, record as never, source as never);
      return 'saved';
    } catch (e) {
      if (SOURCE_KEY_NO_WRITE_ERROR_NAMES.has((e as Error).name)) return 'nothing';
      throw e;
    }
  }

  beforeAll(async () => {
    db = (await getTestDb()) as unknown as typeof db;
    repo = new IPORepository(db as never, noRedis);
  });
  beforeEach(cleanup);
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  // 'bare' is the harder record: no date and no price, so nothing but the key and the type can tell it apart.
  const cases = BOARDS.flatMap((b) => KEYS.flatMap((key) => TYPES.flatMap((t) => ['dated', 'bare'].map((facts) => ({ ...b, key, ...t, facts })))));

  it.each(cases)('$board, matched by $key, type $label, $facts', async (c) => {
    const page = await seedPage(c);
    if (c.key === 'saved source key') {
      const k = sourceKey(c.exchange);
      await db.insert(schema.ipoSourceKeys).values({
        ipoId: page.id, ...k, bindingValue: k.keyValue, state: 'ACTIVE', boundVia: 'symbol', boundBy: 'test',
      } as never);
    }
    const isEvent = !['IPO', 'FPO'].includes(c.type);
    const named = c.key === 'name' || c.key === 'saved source key';
    const record = {
      companyName: named ? page.companyName : `${PREFIX} Other Trading Name Limited`,
      offeringType: c.type,
      offeringTypeExplicit: c.stated ? true : undefined,
      segment: ['IPO', 'FPO', 'OFS'].includes(c.type) ? c.segment : null,
      status: isEvent ? 'OPEN' : 'CLOSED',
      openDate: isEvent ? '2026-12-21' : '2026-12-01',
      closeDate: isEvent ? '2026-12-29' : '2026-12-03',
      priceRangeMin: isEvent ? 70 : 100,
      priceRangeMax: isEvent ? 70 : 105,
      listingExchange: c.exchange,
      isin: c.key === 'ISIN' ? ISIN : undefined,
      symbol: c.key === 'symbol' ? SYMBOL : undefined,
      sourceKeys: c.key === 'saved source key' ? [sourceKey(c.exchange)] : undefined,
      lotSize: isEvent ? 1 : 1200,
    };
    if (c.facts === 'bare') {
      Object.assign(record, { openDate: undefined, closeDate: undefined, priceRangeMin: undefined, priceRangeMax: undefined, lotSize: undefined });
    }

    if (TRUSTS.includes(c.type)) {
      // The row is an IPO but the record says it is a trust: held for review (or nothing), never a second page.
      await send(record, c.exchange).catch((e: Error) => expect(e.message).toContain('held for review'));
      expect(await mine()).toEqual([page]);
      return;
    }
    await send(record, c.exchange);

    const rows = await mine();
    const after = rows.find((r) => r.id === page.id)!;
    if (c.joins) {
      // IPO, FPO and a type only assumed are handled as before: no second row for an identifier or name match.
      if (named) expect(rows.map((r) => r.id)).toEqual([page.id]);
      return;
    }
    expect(after).toEqual(page);
    for (const other of rows.filter((r) => r.id !== page.id)) expect(other.offeringType).toBe(c.type);
  });

  const NSE_RIGHTS_ROW = {
    companyName: `${PREFIX} Industries Limited`, symbol: SYMBOL, series: 'RI', isin: ISIN, status: 'Active',
    issueStartDate: '21-Dec-2026', issueEndDate: '29-Dec-2026', issuePrice: 'Rs.70', issueSize: '1000000',
  };

  it('an NSE rights-list record with the company symbol leaves the page unchanged and gets its own record', async () => {
    const page = await seedPage(BOARDS[0]);
    const record = transformIPOData(NSE_RIGHTS_ROW, 'rights');

    await send(record as never, 'NSE');
    await send(record as never, 'NSE');

    const rows = await mine();
    expect(rows.find((r) => r.id === page.id)).toEqual(page);
    const own = rows.filter((r) => r.id !== page.id);
    expect(own.map((r) => [r.offeringType, r.slug])).toEqual([['RIGHTS', 'wthreezeroone-industries-ltd-2026']]);
  });

  it('once the rights record exists, a record that states no type still reaches the IPO page', async () => {
    const page = await seedPage(BOARDS[0]);
    await send(transformIPOData(NSE_RIGHTS_ROW, 'rights') as never, 'NSE');

    for (const key of [{ symbol: SYMBOL }, { isin: ISIN }, {}]) {
      await send({
        companyName: page.companyName, offeringType: 'IPO', segment: 'MAINBOARD', status: 'CLOSED',
        openDate: '2026-12-01', closeDate: '2026-12-03', priceRangeMin: 100, priceRangeMax: 105,
        listingExchange: 'NSE', lotSize: 1200, ...key,
      }, 'NSE');
    }

    const rows = await mine();
    expect(rows).toHaveLength(2);
    const holds = await db.execute(sql`SELECT count(*)::int AS n FROM audit_logs WHERE action_type = 'IDENTITY_HELD_FOR_REVIEW'`);
    expect((holds.rows[0] as { n: number }).n).toBe(0);
  });
});
