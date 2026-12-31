/**
 * 2B.15, two reads of a price band advert, through the real repositories: the range's proof mark is set or
 * cleared by the latest advert read, so a range an earlier advert proved never stands beside a newer one.
 */
import { describe, it, expect, afterAll, beforeEach } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { db, getRedisClient } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { buildFilingPersistDeps } from '../../src/services/filing-persist-deps.js';
import { persistFilingExtraction } from '../../src/services/filing-persister.js';

const IPO_ID = '7e1b0c52-0000-4000-8000-00000002b015';
const redis = getRedisClient();
const deps = buildFilingPersistDeps(redis);

const passed = (value: unknown, name?: string) => ({ value, check: { passed: true, ...(name ? { name } : {}) } });
const PROOF = 'advert_holding_is_count_over_post_issue_capital';

interface Read { band?: [number, number]; holding?: [number, number] }

function extraction({ band, holding }: Read) {
  return {
    unit: 'MILLION',
    fields: {
      ...(band ? { price_band_floor: passed(band[0]), price_band_cap: passed(band[1]) } : {}),
      ...(holding
        ? {
            promoter_group_holding_post_pct_at_floor: passed(holding[0], PROOF),
            promoter_group_holding_post_pct_at_cap: passed(holding[1], PROOF),
          }
        : {}),
    },
  } as never;
}

async function advert(filingDate: string): Promise<string> {
  const [row] = await db.insert(schema.documents).values({
    ipoId: IPO_ID, type: 'PRICE_BAND_AD', title: 'Price band advertisement', source: 'NSE', filingDate,
    url: `https://x.example/two-reads/${filingDate}.pdf`,
  } as never).returning();
  return (row as { id: string }).id;
}

/** Persist, then record what this document printed, as the auto-persist path does. */
async function read(documentId: string, value: Read): Promise<void> {
  const summary = await persistFilingExtraction(
    IPO_ID, extraction(value), { docType: 'PRICE_BAND_AD', apply: true, documentId } as never, deps
  );
  await db.delete(schema.documentFieldReceipts).where(eq(schema.documentFieldReceipts.documentId, documentId));
  const rows = (summary.receipt_fields ?? []).map((f) => ({
    documentId, tableName: f.tableName, rowKey: f.rowKey ?? '', fieldName: f.fieldName, value: f.value,
  }));
  if (rows.length > 0) await db.insert(schema.documentFieldReceipts).values(rows as never).onConflictDoNothing();
}

async function mark(): Promise<unknown> {
  const [row] = await db.select().from(schema.fieldSources).where(and(
    eq(schema.fieldSources.ipoId, IPO_ID),
    eq(schema.fieldSources.tableName, 'ipo_valuation'),
    eq(schema.fieldSources.fieldName, 'PRICE_BAND_AD')
  ));
  return (row?.dataLineage as { advertHoldingPost?: unknown } | null)?.advertHoldingPost ?? null;
}

async function reset(segment: 'MAINBOARD' | 'SME' = 'MAINBOARD'): Promise<void> {
  await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));
  await db.insert(schema.ipos).values({
    id: IPO_ID, companyName: 'Two Reads Fixture Ltd', slug: 'two-reads-fixture-ltd', status: 'UPCOMING',
    offeringType: 'IPO', segment, priceRangeMin: 100, priceRangeMax: 106, faceValue: 5, lotSize: 141,
  } as never);
  await redis.flushdb();
}

const setBand = async (floor: number, cap: number) => {
  await db.execute(sql`update ipos set price_range_min=${floor}, price_range_max=${cap} where id=${IPO_ID}::uuid`);
};

const FIRST: Read = { band: [100, 106], holding: [74.45, 75.03] };

afterAll(async () => {
  await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));
  await redis.quit();
});

describe('two reads of a price band advert', () => {
  beforeEach(() => reset());

  it('marks a proven pair', async () => {
    await read(await advert('2026-12-22'), FIRST);
    expect(await mark()).toEqual({ floor: 74.45, cap: 75.03 });
  });

  it('clears the mark when a newer advert at another band does not prove its own range', async () => {
    await read(await advert('2026-12-22'), FIRST);
    await setBand(110, 116);
    await read(await advert('2026-12-27'), { band: [110, 116] });
    expect(await mark()).toBeNull();
  });

  it('clears the mark when a newer advert at the same band refuses the holding', async () => {
    await read(await advert('2026-12-22'), FIRST);
    await read(await advert('2026-12-27'), { band: [100, 106] });
    expect(await mark()).toBeNull();
  });

  it('clears the mark when the newer advert gives no valuation figure at all', async () => {
    await read(await advert('2026-12-22'), FIRST);
    await read(await advert('2026-12-27'), {});
    expect(await mark()).toBeNull();
  });

  it('clears the mark when the same advert is read again and now refuses', async () => {
    const id = await advert('2026-12-22');
    await read(id, FIRST);
    await read(id, { band: [100, 106] });
    expect(await mark()).toBeNull();
  });

  it('keeps the mark when the same advert proves the same pair again', async () => {
    const id = await advert('2026-12-22');
    await read(id, FIRST);
    await read(id, FIRST);
    expect(await mark()).toEqual({ floor: 74.45, cap: 75.03 });
  });

  it('shows the newer range after proven then proven at another band', async () => {
    await read(await advert('2026-12-22'), FIRST);
    await setBand(110, 116);
    await read(await advert('2026-12-27'), { band: [110, 116], holding: [73.1, 73.9] });
    expect(await mark()).toEqual({ floor: 73.1, cap: 73.9 });
  });

  it('marks a proven read that follows a refused one', async () => {
    await read(await advert('2026-12-22'), { band: [100, 106] });
    await read(await advert('2026-12-27'), FIRST);
    expect(await mark()).toEqual({ floor: 74.45, cap: 75.03 });
  });

  it('leaves the newer mark alone when an older advert is read after it', async () => {
    await setBand(110, 116);
    await read(await advert('2026-12-27'), { band: [110, 116], holding: [73.1, 73.9] });
    await read(await advert('2026-12-22'), { band: [100, 106] });
    expect(await mark()).toEqual({ floor: 73.1, cap: 73.9 });
    await read(await advert('2026-12-21'), FIRST);
    expect(await mark()).toEqual({ floor: 73.1, cap: 73.9 });
  });

  it('does not let an older advert read after a newer refused one mark its old range', async () => {
    await setBand(110, 116);
    await read(await advert('2026-12-27'), { band: [110, 116] });
    await read(await advert('2026-12-22'), FIRST);
    expect(await mark()).toBeNull();
  });

  it('applies the same rule to an SME IPO', async () => {
    await reset('SME');
    await read(await advert('2026-12-22'), FIRST);
    await read(await advert('2026-12-27'), { band: [100, 106] });
    expect(await mark()).toBeNull();
  });
});
