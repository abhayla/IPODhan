/**
 * OD-339 on ipodhan_test with the real SQL: an unread notice holds, a read one is applied to the stored
 * rows with the old value logged, and a zip of an unlisted IPO is listed again after a day.
 *
 *   DATABASE_URL=postgresql://<user>:<pw>@localhost:5432/ipodhan_test \
 *     npx vitest run -c vitest.integration.config.ts tests/integration/corrigendum-apply.integration.test.ts
 */
import fs from 'node:fs';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { DocumentRepository } from '@ipodhan/shared/repositories';
import { FieldSourcesRepository } from '@ipodhan/shared/repositories/field-sources-repository';
import { cleanupTestDb, getTestDb } from '../test-utils/db';
import { applyCorrections } from '../../src/services/corrigendum-apply';
import { persistFilingExtraction } from '../../src/services/filing-persister';
import { buildFilingPersistDeps } from '../../src/services/filing-persist-deps';
import { hasUncheckedCorrigendum, loadUnreadNotices } from '../../src/services/unchecked-corrigendum';

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-9332-000000000001';
const DOC = '00000000-0000-4000-9332-000000000002';
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] } as never;
const pages: string[] = JSON.parse(
  fs.readFileSync(new URL('../fixtures/corrigendum/apar.json', import.meta.url), 'utf8')
).pages;

describe.skipIf(!DATABASE_URL)('OD-339: a correction notice reaches the stored rows', () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const one = async (query: ReturnType<typeof sql>) =>
    ((await db.execute(query)) as unknown as { rows: Record<string, unknown>[] }).rows[0];
  const cleanup = () => db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);

  const seed = async () => {
    await db.execute(sql`DELETE FROM data_conflicts WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`DELETE FROM field_protection_metadata WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`DELETE FROM financial_statements WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`DELETE FROM financial_data WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`DELETE FROM ipo_details WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`UPDATE ipos SET issue_size = 187440000 WHERE id = ${IPO}::uuid`);
    await db.execute(sql`INSERT INTO ipo_details (ipo_id, market_maker_shares, shares_pre_issue, shares_post_issue, fresh_issue, ofs_issue, data_source)
      VALUES (${IPO}::uuid, 120000, 7010000, 9509200, 187440000, 0, 'TEST')`);
    await db.execute(sql`INSERT INTO financial_data (ipo_id, net_worth, promoter_holding_post_issue)
      VALUES (${IPO}::uuid, 16.42, 73.72)`);
    await db.execute(sql`DELETE FROM ipo_valuation WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`INSERT INTO ipo_valuation (ipo_id, pricing_event, price_cap, total_shares_at_cap, fresh_shares_at_cap, shares_at_cap)
      VALUES (${IPO}::uuid, ${schema.pricingEventEnum.enumValues[0]}::pricing_event, 75, 2499200, 2499200, 2499200)`);
    await db.execute(sql`DELETE FROM field_sources WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source)
      VALUES (${IPO}::uuid, 'ipo_details', '', 'ofsIssue', 'DRHP')`);
  };

  beforeAll(async () => {
    db = (await getTestDb()) as unknown as typeof db;
    await cleanup();
    await db.insert(schema.ipos).values({
      id: IPO, companyName: 'Apar Advertisers Ltd', slug: 'od332-test-ltd', status: 'CLOSED', segment: 'SME',
      offeringType: 'IPO', priceRangeMin: 71, priceRangeMax: 75,
    } as never);
    await seed();
    await db.execute(sql`INSERT INTO documents (id, ipo_id, type, url, title, sha256, zip_members_checked_at)
      VALUES (${DOC}::uuid, ${IPO}::uuid, 'CORRIGENDUM', 'https://example.invalid/od332.zip', 'Notice', ${'a'.repeat(64)},
              (now() AT TIME ZONE 'UTC') - interval '2 days')`);
  });

  afterAll(async () => {
    await cleanup();
    await cleanupTestDb();
  });

  it('lists the zip of an unlisted IPO again after a day', async () => {
    const repo = new DocumentRepository(db as never, noRedis);
    const listed = await repo.listZipsWithUncheckedMembers({ slug: 'od332-test-ltd' });
    expect(listed.map((z) => z.documentId)).toEqual([DOC]);
  });

  it('holds and asks for a read while the notice has no page text', async () => {
    expect(await hasUncheckedCorrigendum(db, IPO)).toBe(true);
    expect((await loadUnreadNotices(db, IPO)).map((n) => n.id)).toEqual([DOC]);
    expect(await applyCorrections(db, IPO, noRedis)).toEqual([]);
  });

  it('leaves a figure an admin holds', async () => {
    await db.execute(sql`UPDATE documents SET created_at = '2026-12-17' WHERE id = ${DOC}::uuid`);
    await db.insert(schema.documentPages).values(pages.map((text, i) => ({ documentId: DOC, pageNumber: i + 1, text })));
    await db.execute(sql`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected)
      VALUES (${IPO}::uuid, 'ipo_details', 'marketMakerShares', true)`);
    const changed = await applyCorrections(db, IPO, noRedis);
    expect(changed.map((c) => c.column)).not.toContain('marketMakerShares');
    await db.execute(sql`DELETE FROM field_protection_metadata WHERE ipo_id = ${IPO}::uuid`);
  });

  it('corrects again a count the old filing wrote back', async () => {
    await seed();
    const total = async () =>
      Number((await one(sql`SELECT total_shares_at_cap AS n FROM ipo_valuation WHERE ipo_id = ${IPO}::uuid`)).n);
    await applyCorrections(db, IPO, noRedis);
    expect(await total()).toBe(2507200);
    await db.execute(sql`UPDATE ipo_valuation SET total_shares_at_cap = 2499200 WHERE ipo_id = ${IPO}::uuid`);
    await applyCorrections(db, IPO, noRedis);
    expect(await total()).toBe(2507200);
    const receipt = await one(sql`SELECT source, data_lineage->>'docType' AS doc_type FROM field_sources
      WHERE ipo_id = ${IPO}::uuid AND table_name = 'ipo_valuation' AND field_name = 'totalSharesAtCap'`);
    expect(receipt).toEqual({ source: 'DRHP', doc_type: 'CORRIGENDUM' });
    await seed();
  });

  it('blanks a named figure it cannot read and queues it for the admin', async () => {
    await seed();
    await applyCorrections(db, IPO, noRedis);
    const details = await one(sql`SELECT shares_post_issue, fresh_issue FROM ipo_details WHERE ipo_id = ${IPO}::uuid`);
    expect(details.shares_post_issue).toBeNull();
    // The amount worked from the replaced count is awaited too; no new amount is calculated.
    expect(details.fresh_issue).toBeNull();
    // Rule 5: with no offer for sale the fresh count follows the total, and the receipt says how.
    const fresh = await one(sql`SELECT v.fresh_shares_at_cap AS n, s.data_lineage->'calculated'->>'formula' AS formula
      FROM ipo_valuation v JOIN field_sources s ON s.ipo_id = v.ipo_id AND s.field_name = 'freshSharesAtCap'
     WHERE v.ipo_id = ${IPO}::uuid`);
    expect([Number(fresh.n), fresh.formula]).toEqual([2507200, 'fresh = total - offer for sale']);
    const open = await one(sql`SELECT count(*) AS n FROM data_conflicts
      WHERE ipo_id = ${IPO}::uuid AND field_name = 'sharesPostIssue' AND resolved_at IS NULL`);
    expect(Number(open.n)).toBe(1);
    await seed();
  });

  // A new IPO whose notice is on file before a filing is first read, for every type the persister takes.
  it.each(['PRICE_BAND_AD', 'RHP', 'DRHP', 'PROSPECTUS'] as const)('publishes no superseded figure when the %s is read after the notice', async (docType) => {
    await seed();
    await db.execute(sql`UPDATE ipos SET issue_size = NULL WHERE id = ${IPO}::uuid`);
    for (const table of ['ipo_details', 'ipo_valuation', 'financial_data', 'field_sources']) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE ipo_id = ${IPO}::uuid`);
    }
    const passed = (value: unknown) => ({ value, check: { passed: true } });
    const result = await persistFilingExtraction(
      IPO,
      {
        doc_type: docType, source_doc: 'od332.pdf', pages: 4, extraction_status: 'OK', unit: 'lakhs', fiscal_years: [],
        fields: {
          fresh_issue_amount: passed(1874.4), ofs_amount: passed(0), offer_shares_total: passed(2499200),
          shares_pre_issue: passed(7010000), price_band_floor: passed(71), price_band_cap: passed(75),
          shares_post_issue: passed(9509200), market_cap_at_cap: passed(7131.9),
        },
      } as never,
      { docType, apply: true },
      buildFilingPersistDeps(noRedis)
    );
    expect(result).toBeDefined();
    await applyCorrections(db, IPO, noRedis);
    const stored = await one(sql`SELECT i.issue_size, d.fresh_issue, d.shares_post_issue, f.market_cap, v.mcap_at_cap,
             v.total_shares_at_cap, v.fresh_shares_at_cap, v.price_cap::float AS price_cap
      FROM ipos i
      LEFT JOIN ipo_details d ON d.ipo_id = i.id
      LEFT JOIN financial_data f ON f.ipo_id = i.id
      LEFT JOIN ipo_valuation v ON v.ipo_id = i.id
     WHERE i.id = ${IPO}::uuid`);
    // The price proves the document was saved; nothing superseded came with it.
    // A draft has no price band.
    expect(stored).toEqual({
      issue_size: null, fresh_issue: null, shares_post_issue: null, market_cap: null, mcap_at_cap: null,
      total_shares_at_cap: null, fresh_shares_at_cap: null, price_cap: docType === 'DRHP' ? null : 75,
    });
    await seed();
  });

  // The figure, its log and its receipt are one write: if the receipt fails, the figure keeps its value.
  it('changes nothing when the field_sources receipt cannot be written', async () => {
    await seed();
    const spy = vi.spyOn(FieldSourcesRepository.prototype, 'trackFieldUpdate').mockRejectedValue(new Error('no receipt'));
    expect(await applyCorrections(db, IPO, noRedis)).toEqual([]);
    spy.mockRestore();
    const row = await one(sql`SELECT market_maker_shares FROM ipo_details WHERE ipo_id = ${IPO}::uuid`);
    expect(Number(row.market_maker_shares)).toBe(120000);
    const logged = await one(sql`SELECT count(*) AS n FROM data_conflicts WHERE ipo_id = ${IPO}::uuid`);
    expect(Number(logged.n)).toBe(0);
  });

  // Two notices across two passes: the second corrects what the first wrote.
  it('lets a later notice correct an earlier correction, then has nothing left to do', async () => {
    await seed();
    await applyCorrections(db, IPO, noRedis);
    const later = '00000000-0000-4000-9332-000000000003';
    await db.execute(sql`INSERT INTO documents (id, ipo_id, type, url, title, sha256, filing_date)
      VALUES (${later}::uuid, ${IPO}::uuid, 'CORRIGENDUM', 'https://example.invalid/second_28122026.pdf', 'Second', ${'b'.repeat(64)}, '2026-12-28')`);
    await db.insert(schema.documentPages).values([{ documentId: later, pageNumber: 1, text:
      'APAR ADVERTISERS LIMITED. The allocation of Equity Shares shall be read as follows: Categories No. of Equity Shares Percentage (%) Market Maker Reservation Portion 1,28,000 5.10% of the Total issue Net Issue to Public 23,84,000 25.02 % of the post issue capital Total Issue 25,12,000' }]);
    await applyCorrections(db, IPO, noRedis);
    const stored = await one(sql`SELECT d.market_maker_shares AS mm, v.total_shares_at_cap AS total, v.fresh_shares_at_cap AS fresh
      FROM ipo_details d JOIN ipo_valuation v ON v.ipo_id = d.ipo_id WHERE d.ipo_id = ${IPO}::uuid`);
    expect([Number(stored.mm), Number(stored.total), Number(stored.fresh)]).toEqual([128000, 2512000, 2512000]);
    expect(await applyCorrections(db, IPO, noRedis)).toEqual([]);
    await db.execute(sql`DELETE FROM documents WHERE id = ${later}::uuid`);
    await seed();
  });

  it('sets the earlier figure again when a later notice restores it', async () => {
    await seed();
    await applyCorrections(db, IPO, noRedis);
    const later = '00000000-0000-4000-9332-000000000004';
    await db.execute(sql`INSERT INTO documents (id, ipo_id, type, url, title, sha256, filing_date)
      VALUES (${later}::uuid, ${IPO}::uuid, 'CORRIGENDUM', 'https://example.invalid/third_28122026.pdf', 'Third', ${'c'.repeat(64)}, '2026-12-28')`);
    await db.insert(schema.documentPages).values([{ documentId: later, pageNumber: 1, text:
      'APAR ADVERTISERS LIMITED. The allocation of Equity Shares shall be read as follows: Categories No. of Equity Shares Percentage (%) Market Maker Reservation Portion 1,20,000 4.80% of the Total issue Net Issue to Public 23,79,200 25.02 % of the post issue capital Total Issue 24,99,200' }]);
    await applyCorrections(db, IPO, noRedis);
    const stored = await one(sql`SELECT d.market_maker_shares AS mm, v.total_shares_at_cap AS total, v.fresh_shares_at_cap AS fresh
      FROM ipo_details d JOIN ipo_valuation v ON v.ipo_id = d.ipo_id WHERE d.ipo_id = ${IPO}::uuid`);
    expect([Number(stored.mm), Number(stored.total), Number(stored.fresh)]).toEqual([120000, 2499200, 2499200]);
    expect(await applyCorrections(db, IPO, noRedis)).toEqual([]);
    await db.execute(sql`DELETE FROM documents WHERE id = ${later}::uuid`);
    await seed();
  });

  it('leaves a value that changed after the plan was made', async () => {
    await seed();
    const racing = {
      execute: (query: never) => db.execute(query),
      transaction: async (run: never) => {
        await db.execute(sql`UPDATE ipo_details SET market_maker_shares = 130000 WHERE ipo_id = ${IPO}::uuid AND market_maker_shares = 120000`);
        return db.transaction(run);
      },
    };
    const changed = await applyCorrections(racing as never, IPO, noRedis);
    expect(changed.map((c) => c.column)).not.toContain('marketMakerShares');
    const row = await one(sql`SELECT market_maker_shares FROM ipo_details WHERE ipo_id = ${IPO}::uuid`);
    expect(Number(row.market_maker_shares)).toBe(130000);
    await seed();
  });

  it('leaves a financial statements list an admin owns', async () => {
    await db.execute(sql`INSERT INTO financial_statements (ipo_id, fiscal_year, basis, unit, net_worth)
      VALUES (${IPO}::uuid, 2026, 'STANDALONE', 'LAKH', 1642.29)`);
    await db.execute(sql`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected)
      VALUES (${IPO}::uuid, 'financial_statements', '*', true)`);
    const changed = await applyCorrections(db, IPO, noRedis);
    expect(changed.map((c) => c.table)).not.toContain('financial_statements');
    await seed();
  });

  it('writes the corrected figures, logs the old ones, and then has nothing left to do', async () => {
    const changed = await applyCorrections(db, IPO, noRedis);
    expect(changed.length).toBeGreaterThan(0);
    const details = await one(sql`SELECT market_maker_shares FROM ipo_details WHERE ipo_id = ${IPO}::uuid`);
    expect(Number(details.market_maker_shares)).toBe(126400);
    const fin = await one(sql`SELECT net_worth, promoter_holding_post_issue FROM financial_data WHERE ipo_id = ${IPO}::uuid`);
    // 73.72 held, "instead of 73.71" printed: left alone.
    expect([Number(fin.net_worth), Number(fin.promoter_holding_post_issue)]).toEqual([16.37, 73.72]);
    const log = await one(sql`SELECT value1, value2 FROM data_conflicts WHERE ipo_id = ${IPO}::uuid AND field_name = 'marketMakerShares'`);
    expect(log).toMatchObject({ value1: '120000', value2: '126400' });
    expect(await applyCorrections(db, IPO, noRedis)).toEqual([]);
  });
});
