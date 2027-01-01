/**
 * Requirement 11.3 (W11-01 follow-up): another company's document planted on an IPO of each type. The document is
 * read by the REAL persister, so the rows and the per-row receipts are what production writes; then the other company
 * appears and the daily job runs.
 */
import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db, getRedisClient } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { FieldSourcesRepository } from '@ipodhan/shared';
import { buildFilingPersistDeps } from '../../src/services/filing-persist-deps.js';
import { persistFilingExtraction } from '../../src/services/filing-persister.js';
import { findForeignDocuments, repairForeignDocument } from '../../src/services/foreign-document-repair.js';
import { runForeignDocumentJob } from '../../src/scheduler/jobs/foreign-document-job.js';
import { makeIssueStructureFillDeps } from '../../src/services/chittorgarh-issue-structure-fill.js';
import { filterPatchUnderHold } from '@ipodhan/shared/services/field-hold';

// The document reader's table switches, as production has them (the deps below read them once).
vi.hoisted(() => {
  process.env.ENABLE_DOC_RESERVATION = 'true';
  process.env.ENABLE_DOC_SELLING_SHAREHOLDERS = 'true';
});

const VICTIM = '11300000-0000-4000-8000-000000000001';
const OTHER = '11300000-0000-4000-8000-000000000002';
const VICTIM_CIN = 'U31909UP1972PLC003635';
const OTHER_CIN = 'U74999MH2010PLC207187';
const redis = getRedisClient();
const deps = buildFilingPersistDeps(redis);
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: any[] }).rows;

const TABLES = [
  'promoters', 'ipo_risk_factors', 'promoter_acquisition_ranges', 'financial_statements', 'ipo_valuation',
  'ipo_reservation', 'ipo_selling_shareholders', 'peer_companies', 'ipo_intermediaries', 'ipo_shareholding',
] as const;
const NONE = Object.fromEntries(TABLES.map((t) => [t, 0]));
const counts = async () => {
  const out: Record<string, number> = {};
  for (const t of TABLES) out[t] = (await q(sql`SELECT count(*)::int AS n FROM ${sql.identifier(t)} WHERE ipo_id = ${VICTIM}::uuid`))[0].n;
  return out;
};

const ok = (value: unknown) => ({ value, check: { passed: true } });
const cell = (value: number) => ({ value, quote: `Zzq ${value}`, page: 1, check: { passed: true } });
const foreignExtraction = {
  unit: 'MILLION',
  fields: {
    promoter_names: ok(['Zzq Foreign Promoter', 'Zzq Second Foreign Promoter']),
    risk_factors: ok([{ seq: 1, heading: 'Zzq we depend on one foreign plant', body: 'Zzq body of the foreign risk.' }]),
    waca_last_1y: ok(12.5),
    cap_multiple_last_1y: ok(3.2),
    price_band_floor: ok(100),
    price_band_cap: ok(106),
    promoter_group_holding_post_pct_at_floor: ok(74.45),
    promoter_group_holding_post_pct_at_cap: ok(75.03),
    financial_basis: ok('restated standalone'),
    revenue_by_fy: ok({ '2026': 5000, '2025': 4000 }),
    pat_by_fy: ok({ '2026': 500, '2025': 400 }),
    offer_shares_total: cell(1000000),
    offer_shares_ofs: cell(1000),
    rsv_qib: cell(500000),
    rsv_nii: cell(150000),
    rsv_retail: cell(350000),
    selling_shareholders: ok([{ name: 'Zzq Foreign Seller', holderType: 'PROMOTER', sharesOffered: 1000, amountInr: null, quote: 'Zzq 1,000', page: 1 }]),
    peer_companies: ok([{ name: 'Zzq Foreign Peer Limited', pe: '12.5', eps_basic: '4.2', ronw_pct: '11.1', nav: '40.5' }]),
    issue_banks: ok([{ name: 'HDFC Bank Limited', role: 'SPONSOR_BANK' }]),
    shareholding: ok([
      { holderClass: 'Promoter and promoter group', sharesPre: 67408400, pctPre: 99.94, sharesPost: 55408400, pctPost: 74.93 },
      { holderClass: 'Public and others', sharesPre: 39100, pctPre: 0.06, sharesPost: null, pctPost: 25.07 },
    ]),
  },
} as never;

async function wipe(): Promise<void> {
  for (const id of [VICTIM, OTHER]) await db.delete(schema.ipos).where(eq(schema.ipos.id, id));
}

/** The two lists the Chittorgarh issue-structure fill writes, through its own write path. */
async function chittorgarhFill(): Promise<void> {
  const fill = makeIssueStructureFillDeps({
    db: db as never, redis: redis as never, filterPatchUnderHold: filterPatchUnderHold as never,
    fieldSources: new FieldSourcesRepository(db as never, redis) as never,
    fetchHtml: async () => '', logger: { info: () => {}, warn: () => {} },
  });
  await fill.apply(
    { id: VICTIM, slug: 'zzq113-victim-testco', companyName: 'Zzq113 Victim Testco Ltd', verifierUrl: 'https://www.chittorgarh.com/ipo/zzq113/1/' },
    {
      ipos: {}, ipo_details: {}, ipo_valuation: {}, pricingEvent: 'PRICE_BAND_AD', withheld: {}, anchor: null, reservationAllottees: [],
      reservationSet: [{ category: 'QIB', shares: 700, maxAllottees: null }, { category: 'RETAIL', shares: 300, maxAllottees: null }],
      sellerSet: [{ name: 'Zzq Real Seller', holderType: 'PROMOTER', sharesOffered: null, amountInr: 900 }],
    } as never
  );
}
const lists = async () => ({
  reservation: (await q(sql`SELECT category, shares::int AS shares FROM ipo_reservation WHERE ipo_id = ${VICTIM}::uuid ORDER BY category`)),
  sellers: (await q(sql`SELECT name FROM ipo_selling_shareholders WHERE ipo_id = ${VICTIM}::uuid`)).map((r) => r.name),
});

async function plant(segment: 'MAINBOARD' | 'SME', exchange: string, { chittorgarhFirst = false } = {}): Promise<string> {
  await db.insert(schema.ipos).values({
    id: VICTIM, companyName: 'Zzq113 Victim Testco Ltd', slug: 'zzq113-victim-testco', status: 'UPCOMING', offeringType: 'IPO', segment,
    listingExchanges: [exchange], cin: VICTIM_CIN, openDate: '2026-12-28', closeDate: '2026-12-31', priceRangeMin: 100, priceRangeMax: 106, faceValue: 5, lotSize: 141,
  } as never);
  const [doc] = await db.insert(schema.documents).values({
    ipoId: VICTIM, type: 'RHP', title: 'RHP', source: exchange, url: 'https://x.example/113/foreign.pdf', sha256: 'c'.repeat(64),
  } as never).returning();
  const documentId = (doc as { id: string }).id;
  if (chittorgarhFirst) await chittorgarhFill();
  const summary = await persistFilingExtraction(VICTIM, foreignExtraction, { docType: 'RHP', apply: true, documentId } as never, deps);
  await db.insert(schema.documentFieldReceipts).values(
    [...(summary.receipt_fields ?? []).map((f) => ({ documentId, tableName: f.tableName, rowKey: f.rowKey ?? '', fieldName: f.fieldName, value: f.value })),
      { documentId, tableName: 'ipos', rowKey: '', fieldName: 'cin', value: OTHER_CIN }] as never
  ).onConflictDoNothing();
  await db.insert(schema.documentPages).values({ documentId, pageNumber: 1, text: `Zzq113 Other Company Ltd CIN: ${OTHER_CIN}`, method: 'TEXT' } as never);
  await db.insert(schema.ipos).values({
    id: OTHER, companyName: 'Zzq113 Other Company Ltd', slug: 'zzq113-other-company', status: 'UPCOMING', offeringType: 'IPO', segment: 'MAINBOARD', cin: OTHER_CIN, openDate: '2026-12-28',
  } as never);
  // What the right company's own data looks like: a row no record of the foreign document covers.
  await db.insert(schema.promoters).values({ ipoId: VICTIM, name: 'Zzq Own Promoter', normalizedName: 'zzq own promoter', isPromoterGroup: false } as never);
  if (process.env.SHOW_SKIPS) console.log(JSON.stringify(summary));
  return documentId;
}

const notices: string[] = [];
const bodies: string[] = [];
const run = () =>
  runForeignDocumentJob({
    db: db as never, apply: true, now: new Date(),
    notify: (title, body) => { notices.push(title); bodies.push(body); },
    invalidate: async () => {},
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  });
const repairOnce = async () => {
  const [doc] = (await findForeignDocuments(db as never)).filter((d) => d.ipo.id === VICTIM);
  return repairForeignDocument(db as never, doc, { apply: true });
};

afterAll(async () => {
  await wipe();
  await redis.quit();
});

describe('11.3 table rows written by another company document', () => {
  beforeEach(async () => {
    await wipe();
    await redis.flushdb();
    notices.length = 0;
    bodies.length = 0;
  });

  it.each([
    ['mainboard', 'MAINBOARD', 'NSE'],
    ['NSE SME', 'SME', 'NSE'],
    ['BSE SME', 'SME', 'BSE'],
  ] as const)('%s: every planted row goes, the own row stays, a second run does nothing', async (_name, segment, exchange) => {
    await plant(segment, exchange);
    const before = await counts();
    for (const t of TABLES) expect(before[t], `${t} was planted`).toBeGreaterThan(0);

    const result = await repairOnce();

    expect(await counts()).toEqual({ ...NONE, promoters: 1 });
    expect((await q(sql`SELECT name FROM promoters WHERE ipo_id = ${VICTIM}::uuid`))[0].name).toBe('Zzq Own Promoter');
    expect(result.held).toEqual([]);
    expect(
      (await q(sql`SELECT table_name, field_name FROM field_sources WHERE ipo_id = ${VICTIM}::uuid AND table_name = ANY(string_to_array(${TABLES.join(',')}, ','))`))
    ).toEqual([]);
    expect((await repairOnce().catch(() => null))?.cleared ?? []).toEqual([]);
  });

  it('clears reservation and seller lists the foreign document wrote over a Chittorgarh list', async () => {
    await plant('MAINBOARD', 'NSE', { chittorgarhFirst: true });
    expect((await lists()).sellers).toEqual(['Zzq Foreign Seller']);
    await repairOnce();
    expect(await lists()).toEqual({ reservation: [], sellers: [] });
  });

  it('keeps reservation and seller lists Chittorgarh wrote after the foreign document', async () => {
    await plant('MAINBOARD', 'NSE');
    await chittorgarhFill();
    const result = await repairOnce();
    expect(await lists()).toEqual({
      reservation: [{ category: 'QIB', shares: 700 }, { category: 'RETAIL', shares: 300 }],
      sellers: ['Zzq Real Seller'],
    });
    expect(result.cleared.filter((c) => /^ipo_(reservation|selling)/.test(c))).toEqual([]);
  });

  it('counts a changed cell of a fixed-key table among the unproven ones', async () => {
    await plant('MAINBOARD', 'NSE');
    await db.execute(sql`UPDATE financial_statements SET revenue = revenue + 1 WHERE ipo_id = ${VICTIM}::uuid`);
    const result = await repairOnce();
    expect((await counts()).financial_statements).toBe(2);
    expect(result.unproven).toContain('financial_statements: 2 cell(s) changed since the document wrote them');
  });

  // Tester case C5: today's production reader wrote reservation rows with no record of which document.
  it.each([
    ['mainboard', 'MAINBOARD', 'NSE'],
    ['NSE SME', 'SME', 'NSE'],
    ['BSE SME', 'SME', 'BSE'],
  ] as const)('%s: rows nothing accounts for stay, and the admin is told which table', async (_name, segment, exchange) => {
    const documentId = await plant(segment, exchange);
    await db.execute(sql`DELETE FROM document_field_receipts WHERE document_id = ${documentId}::uuid AND table_name = 'ipo_reservation'`);

    const summary = await run();

    expect((await counts()).ipo_reservation).toBe(3);
    const told = 'ipo_reservation: 3 row(s) stay, nothing says which document wrote them';
    expect(summary.cleared[0].unproven).toContain(told);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('Zzq113 Victim Testco Ltd');
    expect(bodies[0]).toContain(`Check by hand: ${told}`);
    // Rows this run removed are not the admin's to check.
    const byHand = bodies[0].slice(bodies[0].indexOf('Check by hand:'));
    expect(byHand).not.toMatch(/promoters|financial_statements|ipo_valuation|peer_companies/);
  });

  it('the daily job clears them and sends one notice', async () => {
    await plant('MAINBOARD', 'NSE');
    await run();
    expect((await counts()).ipo_risk_factors).toBe(0);
    await run();
    expect(notices).toHaveLength(1);
  });

  it('keeps an admin row and a row the own document also printed', async () => {
    const foreignId = await plant('MAINBOARD', 'NSE');
    await db.execute(sql`
      INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected)
      VALUES (${VICTIM}::uuid, 'ipo_risk_factors', 'rows', true)`);
    const [own] = await db.insert(schema.documents).values({
      ipoId: VICTIM, type: 'PRICE_BAND_AD', title: 'Own advert', source: 'NSE', url: 'https://x.example/113/own.pdf', sha256: 'd'.repeat(64),
    } as never).returning();
    await db.execute(sql`
      INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
      SELECT ${(own as { id: string }).id}::uuid, table_name, row_key, field_name, value FROM document_field_receipts
       WHERE document_id = ${foreignId}::uuid AND table_name = 'promoter_acquisition_ranges'`);

    const result = await repairOnce();

    const after = await counts();
    expect(after.ipo_risk_factors).toBe(1);
    expect(after.promoter_acquisition_ranges).toBe(1);
    expect(after.financial_statements).toBe(0);
    expect(result.held.some((h) => h.startsWith('ipo_risk_factors['))).toBe(true);
    expect(result.ownDocumentAgrees).toContain('promoter_acquisition_ranges[1Y]');
  });

  it('leaves and counts a row that changed since the foreign document wrote it', async () => {
    await plant('MAINBOARD', 'NSE');
    await db.execute(sql`UPDATE ipo_risk_factors SET body = 'Zzq rewritten by a later source' WHERE ipo_id = ${VICTIM}::uuid`);
    const result = await repairOnce();
    expect((await counts()).ipo_risk_factors).toBe(1);
    expect(result.unproven.join(' ')).toContain('ipo_risk_factors: 1 row(s)');
  });

  it('clears the worked-out issue size only while it is still what the document printed', async () => {
    const documentId = await plant('MAINBOARD', 'NSE');
    await db.update(schema.ipos).set({ issueSize: 500 } as never).where(eq(schema.ipos.id, VICTIM));
    await db.execute(sql`
      INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
      VALUES (${documentId}::uuid, 'ipos', '', 'issueSize', '500')
      ON CONFLICT (document_id, table_name, row_key, field_name) DO UPDATE SET value = '500'`);
    await db.execute(sql`
      INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, updated_by)
      VALUES (${VICTIM}::uuid, 'ipos', '', 'issueSize', 'DRHP', 100, ${JSON.stringify({ documentId })}::jsonb, 'FILING_PERSISTER')`);
    expect((await repairOnce()).cleared).toContain('ipos.issueSize');
    expect((await q(sql`SELECT issue_size FROM ipos WHERE id = ${VICTIM}::uuid`))[0].issue_size).toBeNull();
  });

  it('a dry run writes nothing', async () => {
    await plant('MAINBOARD', 'NSE');
    const before = await counts();
    const [doc] = (await findForeignDocuments(db as never)).filter((d) => d.ipo.id === VICTIM);
    const result = await repairForeignDocument(db as never, doc, { apply: false });
    expect(result.cleared.length).toBeGreaterThan(0);
    expect(await counts()).toEqual(before);
  });
});
