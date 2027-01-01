/**
 * W11-02 (requirement 11.1): a newer offer document's value replaces the older one through the REAL
 * document job, save step and field-plan walk. Only the PDF, the Python reader and the three website
 * fetchers are replaced. The exchange write is the real `upsertIPO`.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  for (const flag of [
    'ENABLE_DATA_CONSOLIDATION', 'ENABLE_SOURCE_TRACKING', 'ENABLE_CONFLICT_DETECTION', 'ENABLE_CHILD_TABLE_CONSOLIDATION',
    'ENABLE_FILING_AUTO_PERSIST', 'ENABLE_SME_FILING_AUTO_PERSIST', 'ENABLE_FIELD_PLAN', 'ENABLE_FIELD_PLAN_WALK',
  ]) process.env[flag] = 'true';
  process.env.CONSOLIDATION_PERCENTAGE = '100';
  process.env.SOURCE_TRACKING_PERCENTAGE = '100';
  process.env.CONFLICT_DETECTION_PERCENTAGE = '100';
});

import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { db, getRedisClient } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@ipodhan/shared/repositories/ipo-repository';
import { IpoFieldPlanRepository } from '../../../packages/shared/src/repositories/ipo-field-plan-repository';
import { buildAutoPersistDeps, processPendingFilings } from '../../src/services/filing-auto-persist.js';
import { upsertIPO } from '../../src/services/data-persister.js';
import { plantFieldPlanForIpo, createIpoTypeShareLock } from '../../src/services/field-plan-planting.js';
import { walkFieldPlanForIPO } from '../../src/services/field-plan-walk.js';
import * as walkDeps from '../../src/services/field-plan-walk-deps.js';

const redis = getRedisClient();
const repo = new IPORepository(db as never, redis as never);
const created: string[] = [];
const day = (n: number) => new Date(Date.now() + 19_800_000 + n * 86_400_000).toISOString().slice(0, 10);

const SEGMENTS = [
  { key: 'mainboard', segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'], exchange: 'NSE', lot: 130 },
  { key: 'NSE SME', segment: 'SME', listingExchanges: ['NSE'], exchange: 'NSE', lot: 1200 },
  { key: 'BSE SME', segment: 'SME', listingExchanges: ['BSE'], exchange: 'BSE', lot: 1200 },
] as const;
type Segment = (typeof SEGMENTS)[number];

const VERSIONS = [
  { fv: 10, fresh: 300, ofs: 110, registrar: 'KFin Technologies Limited', managers: ['Alpha Capital Limited', 'Beta Securities Limited', 'Gamma Advisors Limited'], lo: 100, hi: 105 },
  { fv: 5, fresh: 400, ofs: 120, registrar: 'MUFG Intime India Private Limited', managers: ['Delta Finserv Limited', 'Epsilon Corporate Advisors Limited', 'Zeta Capital Limited'], lo: 102, hi: 107 },
  { fv: 2, fresh: 500, ofs: 130, registrar: 'Bigshare Services Private Limited', managers: ['Theta Securities Limited', 'Iota Advisors Limited', 'Lambda Capital Limited'], lo: 104, hi: 109 },
] as const;

interface Dates { open: string; close: string; allot: string; list: string }
const LIVE_DATES: Dates = { open: day(10), close: day(13), allot: day(14), list: day(16) };

function extraction(docType: string, segment: Segment, v: (typeof VERSIONS)[number], dates: Dates) {
  const fields: Record<string, unknown> = {};
  const put = (name: string, value: unknown) => { fields[name] = { value, check: { passed: true } }; };
  put('face_value', v.fv);
  put('lot_size', segment.lot);
  put('fresh_issue_amount', v.fresh);
  put('ofs_amount_at_cap', v.ofs);
  put('total_offer_amount_at_cap', v.fresh + v.ofs);
  put('registrar_name', v.registrar);
  put('lead_managers', v.managers);
  put('open_date', dates.open);
  put('close_date', dates.close);
  put('basis_of_allotment_date', dates.allot);
  put('listing_date', dates.list);
  put('price_band_floor', v.lo);
  put('price_band_cap', v.hi);
  return { doc_type: docType, unit: 'million', ocr_pages: [], fields };
}

const LETTERS = 'Abcdefghij';
let fixture = 0;
async function createIpo(segment: Segment, extra: Record<string, unknown> = {}) {
  const id = randomUUID();
  const tag = [...`${Date.now() % 100000}${fixture++}`].map((d) => LETTERS[Number(d)]).join('').toLowerCase();
  const name = `Walknewer ${tag}works Industries Limited`;
  await db.insert(schema.ipos).values({
    id, companyName: name, slug: `walknewer-${tag}`, status: 'UPCOMING', offeringType: 'IPO', segment: segment.segment,
    category: segment.segment === 'SME' ? 'SME' : 'MAINBOARD', listingExchanges: [...segment.listingExchanges], ...extra,
  } as never);
  created.push(id);
  const planRepo = new IpoFieldPlanRepository(db as never, redis as never);
  await plantFieldPlanForIpo(
    { id, segment: segment.segment, listingExchanges: [...segment.listingExchanges] },
    { fieldPlanRepository: planRepo as never, lockIpoType: createIpoTypeShareLock(db as never, (tx) => new IpoFieldPlanRepository(tx as never, redis as never)) }
  );
  return { id, name, segment };
}
type Fixture = Awaited<ReturnType<typeof createIpo>>;

async function walk(ipo: Fixture) {
  const notPrinted = async () => ({ outcome: 'NOT_PRINTED' }) as never;
  await redis.flushdb();
  await walkFieldPlanForIPO(
    ipo.id,
    {
      fieldPlanRepository: new IpoFieldPlanRepository(db as never, redis as never) as never,
      orchestrator: walkDeps.buildFieldPlanWalkOrchestrator(),
      sourceFetchers: { DOC: walkDeps.buildFieldPlanWalkFetchers(redis as never).DOC, NSE: notPrinted, BSE: notPrinted, CHITTORGARH: notPrinted } as never,
      ipoRepository: repo as never,
      ...walkDeps.buildFieldPlanWalkReopenDeps(redis as never),
      ...walkDeps.buildFieldPlanWalkHoldDeps(redis as never),
    } as never,
    { deadlineMs: Number.MAX_SAFE_INTEGER, now: () => 0 } as never
  );
}

/** The real document job on one filing, then the real walk. Returns the document id. */
async function readDocument(ipo: Fixture, type: 'RHP' | 'PROSPECTUS', filed: string, version: 0 | 1 | 2, dates: Dates = LIVE_DATES) {
  const sha = createHash('sha256').update(randomUUID()).digest('hex');
  const [doc] = await db.insert(schema.documents).values({
    ipoId: ipo.id, type, title: type, url: `https://nsearchives.nseindia.com/corporate/${sha}.pdf`, sha256: sha,
    filingDate: filed, exchange: 'NSE', extractionStatus: 'PENDING', sequenceNumber: version + 1,
  } as never).returning();
  await redis.flushdb();
  const deps = buildAutoPersistDeps(redis);
  deps.runExtractor = (() => ({ ok: true, extraction: extraction(type, ipo.segment, VERSIONS[version], dates) })) as never;
  deps.fileExists = (path: string) => path.includes(sha.slice(0, 8));
  deps.storeDir = join(tmpdir(), 'w11-02-walk-store');
  const [row] = await db.select().from(schema.ipos).where(eq(schema.ipos.id, ipo.id));
  await processPendingFilings({ id: ipo.id, companyName: ipo.name, slug: row!.slug, segment: row!.segment }, deps);
  const [read] = await db.select().from(schema.documents).where(eq(schema.documents.id, doc!.id));
  expect(read!.extractionStatus, read!.extractionError ?? '').toBe('COMPLETED');
  await walk(ipo);
  return doc!.id;
}

async function exchangeSave(ipo: Fixture) {
  const v = VERSIONS[0];
  await redis.flushdb();
  await upsertIPO(repo as never, {
    companyName: ipo.name, offeringType: 'IPO', category: ipo.segment.segment === 'SME' ? 'SME' : 'MAINBOARD',
    segment: ipo.segment.segment, listingExchange: ipo.segment.exchange, status: 'UPCOMING',
    openDate: new Date(LIVE_DATES.open), closeDate: new Date(LIVE_DATES.close), faceValue: v.fv, lotSize: ipo.segment.lot,
    priceRangeMin: v.lo, priceRangeMax: v.hi, registrar: v.registrar, leadManagers: [...v.managers],
  } as never, ipo.segment.exchange as never);
}

async function stored(ipo: Fixture) {
  const [row] = (await db.select().from(schema.ipos).where(eq(schema.ipos.id, ipo.id))) as any[];
  const contacts = (await db.select().from(schema.ipoIntermediaries).where(eq(schema.ipoIntermediaries.ipoId, ipo.id))) as any[];
  const lineage = async (field: string) => {
    const [source] = (await db.select().from(schema.fieldSources).where(and(eq(schema.fieldSources.ipoId, ipo.id), eq(schema.fieldSources.tableName, 'ipos'), eq(schema.fieldSources.fieldName, field)))) as any[];
    return (source?.dataLineage as { documentId?: string } | null)?.documentId ?? null;
  };
  return {
    registrar: row.registrar as string,
    leadManagers: row.leadManagers as string[],
    priceRangeMin: Number(row.priceRangeMin),
    priceRangeMax: Number(row.priceRangeMax),
    contactRegistrar: contacts.find((c) => c.role === 'REGISTRAR')?.name as string | undefined,
    registrarDocument: await lineage('registrar'),
    leadManagersDocument: await lineage('leadManagers'),
  };
}

beforeAll(async () => {
  await redis.flushdb();
});
afterAll(async () => {
  for (const id of created) await db.delete(schema.ipos).where(eq(schema.ipos.id, id));
  await redis.flushdb();
});

describe.each(SEGMENTS)('W11-02 through the document job and the walk: $key', (segment) => {
  it('a value the walk wrote from an RHP records that RHP, so the prospectus replaces it (F1)', async () => {
    const ipo = await createIpo(segment);
    await exchangeSave(ipo);
    const rhp = await readDocument(ipo, 'RHP', day(-30), 1);
    const first = await stored(ipo);
    expect(first.registrar).toBe(VERSIONS[1].registrar);
    expect(first.registrarDocument).toBe(rhp);

    const prospectus = await readDocument(ipo, 'PROSPECTUS', day(-5), 2);
    const after = await stored(ipo);
    expect(after.registrar).toBe(VERSIONS[2].registrar);
    expect(after.contactRegistrar).toBe(VERSIONS[2].registrar);
    expect(after.registrarDocument).toBe(prospectus);
  });

  it('a newer RHP replaces the registrar and lead managers of an earlier RHP (F2)', async () => {
    const ipo = await createIpo(segment);
    await readDocument(ipo, 'RHP', day(-30), 0);
    const newer = await readDocument(ipo, 'RHP', day(-10), 1);
    const after = await stored(ipo);
    expect(after.registrar).toBe(VERSIONS[1].registrar);
    expect(after.contactRegistrar).toBe(VERSIONS[1].registrar);
    expect(after.leadManagers).toEqual([...VERSIONS[1].managers]);
    expect(after.registrarDocument).toBe(newer);
    expect(after.leadManagersDocument).toBe(newer);
  });

  it('an RHP read after a prospectus still decides the price band, as document type ranks it (F3)', async () => {
    const closed: Dates = { open: day(-8), close: day(-5), allot: day(-2), list: day(2) };
    const ipo = await createIpo(segment, { status: 'CLOSED', openDate: closed.open, closeDate: closed.close });
    await readDocument(ipo, 'PROSPECTUS', day(-4), 2, closed);
    await readDocument(ipo, 'RHP', day(-20), 1, closed);
    const after = await stored(ipo);
    expect([after.priceRangeMin, after.priceRangeMax]).toEqual([VERSIONS[1].lo, VERSIONS[1].hi]);
  });
});
