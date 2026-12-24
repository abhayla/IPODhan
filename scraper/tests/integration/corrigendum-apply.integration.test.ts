/**
 * OD-332 on ipodhan_test with the real SQL: an unread notice holds, a read one is applied to the stored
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

describe.skipIf(!DATABASE_URL)('OD-332: a correction notice reaches the stored rows', () => {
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
    await db.execute(sql`INSERT INTO ipo_details (ipo_id, market_maker_shares, shares_pre_issue, shares_post_issue, fresh_issue, data_source)
      VALUES (${IPO}::uuid, 120000, 7010000, 9509200, 187440000, 'TEST')`);
    await db.execute(sql`INSERT INTO financial_data (ipo_id, net_worth, promoter_holding_post_issue)
      VALUES (${IPO}::uuid, 16.42, 73.72)`);
    await db.execute(sql`DELETE FROM ipo_valuation WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`INSERT INTO ipo_valuation (ipo_id, pricing_event, price_cap, total_shares_at_cap, fresh_shares_at_cap, shares_at_cap)
      VALUES (${IPO}::uuid, ${schema.pricingEventEnum.enumValues[0]}::pricing_event, 75, 2499200, 2499200, 2499200)`);
  };

  beforeAll(async () => {
    db = (await getTestDb()) as unknown as typeof db;
    await cleanup();
    await db.insert(schema.ipos).values({
      id: IPO, companyName: 'OD332 Test Ltd', slug: 'od332-test-ltd', status: 'CLOSED', segment: 'SME',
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
    expect(await applyCorrections(db, IPO, noRedis, 'apply')).toEqual([]);
  });

  it('leaves a figure an admin holds', async () => {
    await db.insert(schema.documentPages).values(pages.map((text, i) => ({ documentId: DOC, pageNumber: i + 1, text })));
    await db.execute(sql`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected)
      VALUES (${IPO}::uuid, 'ipo_details', 'marketMakerShares', true)`);
    const changed = await applyCorrections(db, IPO, noRedis, 'apply');
    expect(changed.map((c) => c.column)).not.toContain('marketMakerShares');
    await db.execute(sql`DELETE FROM field_protection_metadata WHERE ipo_id = ${IPO}::uuid`);
  });

  it('blanks again a superseded amount the old filing wrote back, and apply later fills everything', async () => {
    await seed();
    const money = async () =>
      (await one(sql`SELECT issue_size FROM ipos WHERE id = ${IPO}::uuid`)).issue_size;
    await applyCorrections(db, IPO, noRedis, 'hold');
    expect(await money()).toBeNull();
    await db.execute(sql`UPDATE ipos SET issue_size = 187440000 WHERE id = ${IPO}::uuid`);
    await applyCorrections(db, IPO, noRedis, 'hold');
    expect(await money()).toBeNull();
    await applyCorrections(db, IPO, noRedis, 'apply');
    expect(Number(await money())).toBe(188040000);
    const fin = await one(sql`SELECT net_worth FROM financial_data WHERE ipo_id = ${IPO}::uuid`);
    expect(Number(fin.net_worth)).toBe(16.37);
    // The queue rows 'hold' opened are answered by the value 'apply' wrote.
    const open = await one(sql`SELECT count(*) AS n FROM data_conflicts
      WHERE ipo_id = ${IPO}::uuid AND field_name = 'issueSize' AND resolved_at IS NULL`);
    expect(Number(open.n)).toBe(0);
    // The old filing writes the superseded amount back after the shares were corrected.
    await db.execute(sql`UPDATE ipos SET issue_size = 187440000 WHERE id = ${IPO}::uuid`);
    const repo = new FieldSourcesRepository(db as never, noRedis);
    await applyCorrections(db, IPO, noRedis, 'apply');
    expect(Number(await money())).toBe(188040000);
    const receipt = await one(sql`SELECT source, data_lineage->>'docType' AS doc_type FROM field_sources
      WHERE ipo_id = ${IPO}::uuid AND table_name = 'ipos' AND field_name = 'issueSize'`);
    expect(receipt).toEqual({ source: 'DRHP', doc_type: 'CORRIGENDUM' });
    // Back to the old figures for the next case.
    await seed();
  });

  it('keeps a corrected issue size through repeated hold passes', async () => {
    await seed();
    await db.execute(sql`UPDATE ipos SET issue_size = 188000000 WHERE id = ${IPO}::uuid`);
    for (const pass of [1, 2, 3]) {
      const changed = await applyCorrections(db, IPO, noRedis, 'hold');
      expect(changed.map((c) => c.column)).not.toContain('issueSize');
      if (pass > 1) expect(changed).toEqual([]);
    }
    const row = await one(sql`SELECT issue_size FROM ipos WHERE id = ${IPO}::uuid`);
    expect(Number(row.issue_size)).toBe(188000000);
    await seed();
  });

  // A new IPO whose notice is on file before a filing is first read, for every type the persister takes.
  const orders = (['PRICE_BAND_AD', 'RHP', 'DRHP', 'PROSPECTUS'] as const).flatMap((type) => [[type, 'hold'], [type, 'apply']] as const);
  it.each(orders)('publishes no superseded figure when the %s is read after the notice (%s)', async (docType, mode) => {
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
    await applyCorrections(db, IPO, noRedis, mode);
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
    expect(await applyCorrections(db, IPO, noRedis, 'apply')).toEqual([]);
    spy.mockRestore();
    const row = await one(sql`SELECT issue_size FROM ipos WHERE id = ${IPO}::uuid`);
    expect(Number(row.issue_size)).toBe(187440000);
    // Only the "check the notice" entry; no figure is logged as changed.
    const logged = await one(sql`SELECT count(*) AS n FROM data_conflicts WHERE ipo_id = ${IPO}::uuid AND evidence ? 'rowId'`);
    expect(Number(logged.n)).toBe(0);
  });

  it('leaves a value that changed after the plan was made', async () => {
    await seed();
    const racing = {
      execute: (query: never) => db.execute(query),
      transaction: async (run: never) => {
        await db.execute(sql`UPDATE ipos SET issue_size = 190000000 WHERE id = ${IPO}::uuid AND issue_size = 187440000`);
        return db.transaction(run);
      },
    };
    const changed = await applyCorrections(racing as never, IPO, noRedis, 'apply');
    expect(changed.map((c) => c.column)).not.toContain('issueSize');
    const row = await one(sql`SELECT issue_size FROM ipos WHERE id = ${IPO}::uuid`);
    expect(Number(row.issue_size)).toBe(190000000);
    await seed();
  });

  // Eco Fuel: the notice keeps every share count and changes the limits from 1.03/34.98/63.99 to 50/15/35.
  describe('a changed reservation split', () => {
    const split = async () =>
      (await one(sql`SELECT allocation_pct FROM ipo_details WHERE ipo_id = ${IPO}::uuid`)).allocation_pct;
    const useNotice = async (name: string) => {
      const text: string[] = JSON.parse(fs.readFileSync(new URL(`../fixtures/corrigendum/${name}.json`, import.meta.url), 'utf8')).pages;
      await db.execute(sql`DELETE FROM document_pages WHERE document_id = ${DOC}::uuid`);
      await db.insert(schema.documentPages).values(text.map((t, i) => ({ documentId: DOC, pageNumber: i + 1, text: t })));
    };
    const stored = async (value: string | null) => {
      await seed();
      await db.execute(sql`DELETE FROM field_sources WHERE ipo_id = ${IPO}::uuid`);
      await db.execute(sql`UPDATE ipo_details SET allocation_pct = ${value}::jsonb WHERE ipo_id = ${IPO}::uuid`);
    };
    const OLD = JSON.stringify({ qib: 1.03, nii: 34.98, retail: 63.99 });
    const NEW = { qib: 50, nii: 15, retail: 35 };
    const receipt = () =>
      one(sql`SELECT source, data_lineage->>'docType' AS doc_type, data_lineage->>'correction' AS mode FROM field_sources
        WHERE ipo_id = ${IPO}::uuid AND table_name = 'ipo_details' AND field_name = 'allocationPct'`);

    beforeAll(() => useNotice('ecofuel'));
    afterAll(async () => {
      await useNotice('apar');
      await seed();
    });

    it('blanks the old limits in hold, keeps them blank, and apply writes the printed ones', async () => {
      await stored(OLD);
      expect((await applyCorrections(db, IPO, noRedis, 'hold')).map((c) => c.column)).toEqual(['allocationPct']);
      expect(await split()).toBeNull();
      expect(await receipt()).toEqual({ source: 'DRHP', doc_type: 'CORRIGENDUM', mode: 'hold' });
      expect(await applyCorrections(db, IPO, noRedis, 'hold')).toEqual([]);
      expect(await applyCorrections(db, IPO, noRedis, 'apply')).toHaveLength(1);
      expect(await split()).toEqual(NEW);
      expect(await applyCorrections(db, IPO, noRedis, 'apply')).toEqual([]);
    });

    it('blanks the old limits when the new set cannot be read', async () => {
      await stored(OLD);
      await db.execute(sql`DELETE FROM document_pages WHERE document_id = ${DOC}::uuid`);
      await db.insert(schema.documentPages).values([{ documentId: DOC, pageNumber: 1,
        text: 'QIB Portion: Not more than 1.03% of the Net Issue shall be read as Not more than 50% of the Net Issue' }]);
      expect((await applyCorrections(db, IPO, noRedis, 'apply')).map((c) => c.column)).toEqual(['allocationPct']);
      expect(await split()).toBeNull();
      await useNotice('ecofuel');
    });

    it('lists a notice with an unexplained passage for a check, once', async () => {
      await useNotice('apar');
      await stored(OLD);
      await applyCorrections(db, IPO, noRedis, 'hold');
      await applyCorrections(db, IPO, noRedis, 'hold');
      expect(await split()).toBeNull();
      const listed = await one(sql`SELECT count(*) AS n FROM data_conflicts
        WHERE ipo_id = ${IPO}::uuid AND evidence->>'check' IS NOT NULL AND resolved_at IS NULL`);
      expect(Number(listed.n)).toBe(1);
      await useNotice('ecofuel');
    });

    it('leaves limits that already match', async () => {
      await stored(JSON.stringify(NEW));
      expect(await applyCorrections(db, IPO, noRedis, 'hold')).toEqual([]);
      expect(await split()).toEqual(NEW);
    });

    it('records why nothing is shown when nothing was stored, once', async () => {
      await stored(null);
      expect(await applyCorrections(db, IPO, noRedis, 'hold')).toHaveLength(1);
      expect(await applyCorrections(db, IPO, noRedis, 'hold')).toEqual([]);
      expect((await receipt()).mode).toBe('hold');
      expect(await split()).toBeNull();
    });
  });

  it('leaves a financial statements list an admin owns', async () => {
    await db.execute(sql`INSERT INTO financial_statements (ipo_id, fiscal_year, basis, unit, net_worth)
      VALUES (${IPO}::uuid, 2026, 'STANDALONE', 'LAKH', 1642.29)`);
    await db.execute(sql`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected)
      VALUES (${IPO}::uuid, 'financial_statements', '*', true)`);
    const changed = await applyCorrections(db, IPO, noRedis, 'apply');
    expect(changed.map((c) => c.table)).not.toContain('financial_statements');
    await seed();
  });

  it('writes the corrected figures, logs the old ones, and then has nothing left to do', async () => {
    const changed = await applyCorrections(db, IPO, noRedis, 'apply');
    expect(changed.length).toBeGreaterThan(0);
    const details = await one(sql`SELECT market_maker_shares, shares_post_issue FROM ipo_details WHERE ipo_id = ${IPO}::uuid`);
    expect(Number(details.market_maker_shares)).toBe(126400);
    const fin = await one(sql`SELECT net_worth, promoter_holding_post_issue FROM financial_data WHERE ipo_id = ${IPO}::uuid`);
    expect([Number(fin.net_worth), Number(fin.promoter_holding_post_issue)]).toEqual([16.37, 73.65]);
    const log = await one(sql`SELECT value1, value2 FROM data_conflicts WHERE ipo_id = ${IPO}::uuid AND field_name = 'marketMakerShares'`);
    expect(log).toMatchObject({ value1: '120000', value2: '126400' });
    expect(await applyCorrections(db, IPO, noRedis, 'apply')).toEqual([]);
  });
});
